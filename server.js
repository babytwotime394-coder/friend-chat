const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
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

const clients = new Map(); // ws -> nick

function broadcast(data) {
  const msg = JSON.stringify(data);
  for (const ws of clients.keys()) {
    if (ws.readyState === 1) ws.send(msg);
  }
}

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw); } catch { return; }

    if (data.type === 'join') {
      const nick = String(data.nick || 'Аноним').slice(0, 20);
      clients.set(ws, nick);
      broadcast({ type: 'system', text: `${nick} зашёл в чат` });
      broadcast({ type: 'users', users: [...clients.values()] });
    }

    if (data.type === 'message') {
      const nick = clients.get(ws) || 'Аноним';
      const text = String(data.text || '').slice(0, 500);
      if (!text.trim()) return;
      broadcast({ type: 'message', nick, text, time: Date.now() });
    }
  });

  ws.on('close', () => {
    const nick = clients.get(ws);
    if (nick) {
      clients.delete(ws);
      broadcast({ type: 'system', text: `${nick} вышел` });
      broadcast({ type: 'users', users: [...clients.values()] });
    }
  });
});

server.listen(PORT, () => {
  console.log(`Сервер запущен: http://localhost:${PORT}`);
});process.on('uncaughtException', (err) => {
  console.error('Uncaught:', err);
});
process.on('unhandledRejection', (err) => {
  console.error('Unhandled:', err);
});