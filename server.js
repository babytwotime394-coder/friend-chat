const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;

let history = [];
let onlineUsers = new Map(); // ws -> nick

const server = http.createServer((req, res) => {
  if (req.url === '/ping') {
    res.writeHead(200);
    res.end('pong');
    return;
  }
  if (req.url === '/' || req.url === '/index.html') {
    const file = path.join(__dirname, 'index.html');
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(500);
        res.end('Ошибка чтения index.html');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(data);
    });
  } else {
    res.writeHead(404);
    res.end('Not found');
  }
});

const wss = new WebSocketServer({ server });

function broadcast(data) {
  const msg = JSON.stringify(data);
  for (const ws of onlineUsers.keys()) {
    if (ws.readyState === 1) ws.send(msg);
  }
}

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw); } catch { return; }

    if (data.type === 'join') {
      const nick = String(data.nick || 'Аноним').slice(0, 20);
      onlineUsers.set(ws, nick);

      broadcast({ type: 'users', users: [...onlineUsers.values()] });
      broadcast({ type: 'system', text: `${nick} зашёл в чат` });

      ws.send(JSON.stringify({ type: 'history', messages: history }));
      return;
    }

    if (data.type === 'message') {
      const nick = onlineUsers.get(ws) || 'Аноним';
      const text = String(data.text || '').slice(0, 500);
      if (!text.trim()) return;

      const msg = { type: 'message', nick, text, time: Date.now() };
      history.push(msg);
      if (history.length > 100) history.shift();

      broadcast(msg);
    }
  });

  ws.on('close', () => {
    const nick = onlineUsers.get(ws);
    if (nick) {
      onlineUsers.delete(ws);
      broadcast({ type: 'users', users: [...onlineUsers.values()] });
      broadcast({ type: 'system', text: `${nick} вышел` });
    }
  });
});

server.listen(PORT, () => {
  console.log(`Светограм запущен: http://localhost:${PORT}`);
});