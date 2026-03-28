const https = require("https");
const http = require("http");

exports.handler = async function (event) {
  const shipment = event.queryStringParameters?.shipment;
  if (!shipment) {
    return { statusCode: 400, body: JSON.stringify({ error: "Falta shipment" }) };
  }

  const pasosOrden = ["Creado", "Registrado", "Recolectado", "Ruta a destino", "Entregado"];

  // Intentar múltiples URLs
  const urls = [
    `https://tracking.goboxful.com?shipment=${shipment}`,
    `https://tracking.goboxful.com/shipment/${shipment}`,
    `https://tracking.goboxful.com/track?number=${shipment}`,
  ];

  let html = null;
  let errorMsg = "";

  for (const url of urls) {
    try {
      html = await fetchHtml(url);
      if (html && html.length > 500) break;
      html = null;
    } catch(e) {
      errorMsg = e.message;
      continue;
    }
  }

  // Si no hay HTML, devolver los 5 pasos en "Pendiente" con el link
  // (no error 500 — siempre devolver 200 con lo que tenemos)
  if (!html) {
    const steps = pasosOrden.map(t => ({ title: t, date: "Pendiente", done: false }));
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({ 
        steps, 
        fechaEstimada: null, 
        paqueteria: "Forza Delivery Express",
        htmlError: errorMsg,
        sinConexion: true
      })
    };
  }

  const steps = extraerPasos(html, pasosOrden);
  const fechaEstimada = extraerFechaEstimada(html);
  const paqueteria = extraerPaqueteria(html) || "Forza Delivery Express";

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
    body: JSON.stringify({ steps, fechaEstimada, paqueteria })
  };
};

function fetchHtml(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith("https") ? https : http;
    const req = lib.get(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-HN,es;q=0.9,en;q=0.8",
        "Accept-Encoding": "gzip, deflate, br",
        "Cache-Control": "no-cache",
        "Pragma": "no-cache",
        "Referer": "https://www.goboxful.com/"
      },
      timeout: 12000
    }, (res) => {
      // Seguir redirecciones
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        fetchHtml(res.headers.location).then(resolve).catch(reject);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("Timeout 12s")); });
  });
}

function extraerPasos(html, pasosOrden) {
  const resultados = [];
  for (const paso of pasosOrden) {
    let done = false, fecha = "Pendiente";
    // Patrón 1: paso seguido de fecha con hora
    const r1 = new RegExp(`${paso}\\s+(\\d{1,2}\\s+\\w+\\s+\\d{4}\\s*[·\\-]?\\s*\\d{1,2}:\\d{2}\\s*(?:am|pm)?)`, "i");
    const m1 = html.match(r1);
    if (m1) { done = true; fecha = m1[1].trim(); }
    else {
      // Patrón 2: paso en HTML con fecha cercana
      const r2 = new RegExp(`${paso}[^<]{0,10}<[^>]*>[\\s\\S]{0,200}?(\\d{1,2}\\s+\\w+\\s+\\d{4}[^<]*\\d{1,2}:\\d{2})`, "i");
      const m2 = html.match(r2);
      if (m2) { done = true; fecha = m2[1].trim(); }
      else if (html.includes(`${paso}</span>`) || html.includes(`>${paso}<`)) {
        done = true; fecha = "Completado";
      }
    }
    resultados.push({ title: paso, date: fecha, done });
  }
  // Propagar: si un paso posterior está done, los anteriores también
  let last = -1;
  resultados.forEach((r, i) => { if (r.done) last = i; });
  resultados.forEach((r, i) => { if (i <= last && !r.done) { r.done = true; r.date = "Completado"; } });
  return resultados;
}

function extraerFechaEstimada(html) {
  const ps = [
    /[Ff]echa estimada de entrega[\s\S]{0,150}?(\d{1,2}\s+de\s+\w+\s+\d{4})/i,
    /[Ff]echa estimada[\s\S]{0,150}?(\d{1,2}\s+de\s+\w+\s+\d{4})/i,
    /"estimatedDelivery"\s*:\s*"([^"]+)"/i,
  ];
  for (const p of ps) { const m = html.match(p); if (m) return m[1].trim(); }
  return null;
}

function extraerPaqueteria(html) {
  const ps = [
    />([A-Z][a-zA-Z\s]{2,20})<\/[^>]*>\s*<[^>]*>[^<]*[Ee]nvío a cargo/i,
    /"carrier"\s*:\s*"([^"]+)"/i,
  ];
  for (const p of ps) { const m = html.match(p); if (m && m[1]) return m[1].trim(); }
  return null;
}
