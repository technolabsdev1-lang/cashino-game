const { WebSocketServer, WebSocket } = require('ws');

const STREAM_HOST = 'main-stream-avrkhub.tuknfalt.workers.dev';
const STREAM_ALIASES = {
  casino: 'teen20',
  lottery: 'lucky7',
  football: 'soccer',
  teen20b: 'teen20',
  Teen20b: 'teen20',
  teen20c: 'teen20',
  teen20v1: 'teen20',
  teen62: 'teen6',
  // premium
  pteen: 'teen',
  pteen20: 'teen20',
  pdt20: 'dt20',
  pdt6: 'dt6',
  plucky7: 'lucky7',
  pcard32: 'card32',
  pbaccarat: 'baccarat',
  // tembo
  tteen20: 'teen20',
  // virtual
  vteen: 'teen',
  vteen20: 'teen20',
  vdt6: 'dt6',
  vdt20: 'dt20',
  vlucky7: 'lucky7',
  vteenmuf: 'teenmuf',
  vaaa: 'aaa',
  vbtable: 'btable',
  vrace17: 'race17',
  vbaccarat: 'baccarat',
  vtrio: 'trio',
  vtrap: 'trap',
  vdtl20: 'dtl20',
};

const RTS_UPGRADE_PATH = /^\/rts-proxy\/([^/]+)\/(.*)$/i;

function remoteStreamId(name) {
  const raw = String(name || 'teen20').replace(/[^a-zA-Z0-9_-]/g, '');
  if (STREAM_ALIASES[raw]) return STREAM_ALIASES[raw];
  // Virtual: v + live id. Premium: p + known families only (not poker/poison).
  if (/^v[a-z]/i.test(raw) && raw.length > 2) {
    const stripped = raw.slice(1);
    return STREAM_ALIASES[stripped] || stripped;
  }
  if (/^p(teen|dt|lucky|card|baccarat)/i.test(raw)) {
    const stripped = raw.slice(1);
    return STREAM_ALIASES[stripped] || stripped;
  }
  return raw || 'teen20';
}

function isAllowedRtsHost(host) {
  return /^(stream-cdnx(?:-\d+)?|stream-s-\d+)\.uhdmovies\.online$/i.test(String(host || ''));
}

function attachStreamProxy(server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    let parsed;
    try {
      parsed = new URL(req.url, 'http://localhost');
    } catch (_) {
      socket.destroy();
      return;
    }

    const rtsMatch = String(parsed.pathname || '').match(RTS_UPGRADE_PATH);
    if (rtsMatch) {
      const cdnHost = decodeURIComponent(rtsMatch[1] || '').toLowerCase();
      if (!isAllowedRtsHost(cdnHost)) {
        socket.destroy();
        return;
      }
      let rest = rtsMatch[2] || '';
      if (parsed.search) rest += parsed.search;
      const remoteUrl = `wss://${cdnHost}/${String(rest).replace(/^\/+/, '')}`;
      wss.handleUpgrade(req, socket, head, (client) => {
        const remote = new WebSocket(remoteUrl, {
          headers: {
            Origin: 'https://stream-s-43.uhdmovies.online',
            Referer: 'https://stream-s-43.uhdmovies.online/sports-stream',
            'User-Agent':
              req.headers['user-agent'] ||
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          },
        });
        const closeBoth = () => {
          try { client.close(); } catch (_) {}
          try { remote.close(); } catch (_) {}
        };
        remote.on('open', () => {
          client.on('message', (data, isBinary) => {
            if (remote.readyState === WebSocket.OPEN) remote.send(data, { binary: isBinary });
          });
          remote.on('message', (data, isBinary) => {
            if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
          });
        });
        remote.on('error', closeBoth);
        client.on('error', closeBoth);
        remote.on('close', () => { try { client.close(); } catch (_) {} });
        client.on('close', () => { try { remote.close(); } catch (_) {} });
      });
      return;
    }

    const isPlayerSocket = parsed.searchParams.has('stream')
      || parsed.pathname === '/casino'
      || parsed.pathname === '/livews'
      || parsed.pathname === '/';
    if (!isPlayerSocket) {
      // Do not destroy — leave for other potential handlers / ignore quietly.
      socket.destroy();
      return;
    }

    const streamId = remoteStreamId(parsed.searchParams.get('stream'));
    wss.handleUpgrade(req, socket, head, (client) => {
      const remote = new WebSocket(`wss://${STREAM_HOST}/${encodeURIComponent(streamId)}`);
      const closeBoth = () => {
        try { client.close(); } catch (_) {}
        try { remote.close(); } catch (_) {}
      };

      remote.on('open', () => {
        client.on('message', (data, isBinary) => {
          if (remote.readyState === WebSocket.OPEN) remote.send(data, { binary: isBinary });
        });
        remote.on('message', (data, isBinary) => {
          if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
        });
      });
      remote.on('error', closeBoth);
      client.on('error', closeBoth);
      remote.on('close', () => { try { client.close(); } catch (_) {} });
      client.on('close', () => { try { remote.close(); } catch (_) {} });
    });
  });
}

module.exports = { attachStreamProxy, remoteStreamId, STREAM_ALIASES };
