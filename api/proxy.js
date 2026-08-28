export default async function handler(req, res) {
  // 1. Ekstrak URL Sasaran daripada Query Parameter
  let actualUrl = req.query.url;

  // Sokongan ekstra jika URL dihantar melalui format query mentah
  if (!actualUrl && req.url && req.url.includes('url=')) {
    const rawQuery = req.url.substring(req.url.indexOf('url=') + 4);
    actualUrl = decodeURIComponent(rawQuery);
  }

  // Set Header CORS Asas
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Expose-Headers', '*');

  if (!actualUrl) {
    return res.status(400).send('Sila masukkan parameter URL yang sah');
  }

  // 2. Kendalikan Preflight Request (OPTIONS)
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    const targetUrl = new URL(actualUrl);

    // 3. Header Penyamaran Browser
    const forwardHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/122.0.0.0 Safari/537.36',
      'Accept': '*/*',
      'Referer': `${targetUrl.protocol}//${targetUrl.hostname}/`,
      'Origin': `${targetUrl.protocol}//${targetUrl.hostname}`
    };

    // Teruskan header Range jika dimohon oleh web player
    if (req.headers.range) {
      forwardHeaders['range'] = req.headers.range;
    }

    const fetchOptions = {
      method: req.method === 'HEAD' ? 'GET' : req.method,
      headers: forwardHeaders,
    };

    const response = await fetch(actualUrl, fetchOptions);
    const finalUrl = new URL(response.url || actualUrl);

    // 4. Salin Response Headers & Buang Security Restrictions
    response.headers.forEach((value, key) => {
      const lowerKey = key.toLowerCase();
      if (!['content-security-policy', 'x-frame-options', 'access-control-allow-origin'].includes(lowerKey)) {
        res.setHeader(key, value);
      }
    });

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const isM3u8 = finalUrl.pathname.toLowerCase().endsWith('.m3u8') || 
                   contentType.includes('mpegurl') || 
                   contentType.includes('m3u8') ||
                   contentType.includes('application/x-mpegurl') ||
                   contentType.includes('text/plain');

    // Dapatkan protocol & domain semasa daripada Vercel Request
    const protocol = req.headers['x-forwarded-proto'] || 'https';
    const host = req.headers.host;
    const currentProxyBase = `${protocol}://${host}${req.url.split('?')[0]}`;

    // 5. PROSES MANIFEST M3U8 (Rewrite Semua Pautan M3U8 & TS)
    if (isM3u8) {
      const text = await response.text();
      const lines = text.split('\n');
      const baseUrlFolder = finalUrl.href.substring(0, finalUrl.href.lastIndexOf('/') + 1);

      const newLines = lines.map(line => {
        const trimmed = line.trim();
        if (!trimmed) return trimmed;

        // Rewrite AES Key (#EXT-X-KEY)
        if (trimmed.startsWith('#EXT-X-KEY')) {
          return trimmed.replace(/URI="([^"]+)"/, (match, p1) => {
            const fullKeyUrl = new URL(p1, baseUrlFolder).href;
            return `URI="${currentProxyBase}?url=${encodeURIComponent(fullKeyUrl)}"`;
          });
        }

        // Rewrite Tag yang mengandungi URI (Contoh: #EXT-X-MEDIA)
        if (trimmed.startsWith('#')) {
          if (trimmed.includes('URI="')) {
            return trimmed.replace(/URI="([^"]+)"/, (match, p1) => {
              const fullMediaUrl = new URL(p1, baseUrlFolder).href;
              return `URI="${currentProxyBase}?url=${encodeURIComponent(fullMediaUrl)}"`;
            });
          }
          return trimmed;
        }

        // Rewrite Segmen TS & Sub-playlist M3U8
        let fullTargetUrl;
        try {
          fullTargetUrl = new URL(trimmed, baseUrlFolder).href;
        } catch (e) {
          fullTargetUrl = trimmed;
        }

        return `${currentProxyBase}?url=${encodeURIComponent(fullTargetUrl)}`;
      });

      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      return res.status(response.status).send(newLines.join('\n'));
    }

    // 6. PENYAMPAIAN STREAMING FAIL SEGMEN / CHUNKS (.ts)
    const data = await response.arrayBuffer();
    return res.status(response.status).send(Buffer.from(data));

  } catch (err) {
    return res.status(500).send('Ralat Proxy: ' + err.message);
  }
}
