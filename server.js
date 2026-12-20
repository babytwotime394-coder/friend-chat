const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const ACCOUNTS_FILE = path.join(__dirname, 'accounts.json');

let history = [];
let online = new Map(); // ws -> username
const accounts = new Map(); // username -> { passHash, avatar }
const sessions = new Map(); // token -> username

function loadAccounts() {
  try {
    if (fs.existsSync(ACCOUNTS_FILE)) {
      const raw = fs.readFileSync(ACCOUNTS_FILE, 'utf8');
      const obj = JSON.parse(raw);
      for (const [k, v] of Object.entries(obj)) accounts.set(k, v);
    }
  } catch (e) { console.error('Ошибка загрузки аккаунтов', e); }
}

function saveAccounts() {
  try {
    const obj = {};
    for (const [k, v] of accounts.entries()) obj[k] = v;
    fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(obj), 'utf8');
  } catch (e) { console.error('Ошибка сохранения аккаунтов', e); }
}

const server = http.createServer((req, res) => {
  if (req.url === '/ping') { res.writeHead(200); res.end('pong'); return; }
  if (req.url === '/' || req.url === '/index.html') {
    const file = path.join(__dirname, 'index.html');
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(500); res.end('Ошибка чтения index.html'); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(data);
    });
  } else { res.writeHead(404); res.end('Not found'); }
});

const wss = new WebSocketServer({ server });

function hash(pass) {
  return crypto.createHash('sha256').update(String(pass)).digest('hex');
}

function dmKey(a, b) {
  return 'dm:' + [a, b].sort().join('|');
}

function findUsernameByLogin(login) {
  const l = String(login || '').trim().toLowerCase();
  if (!l) return null;
  for (const [nick] of accounts.entries()) {
    if (nick.toLowerCase() === l) return nick;
  }
  return null;
}

function publicUser(nick) {
  const acc = accounts.get(nick);
  return { nick, avatar: acc && acc.avatar ? acc.avatar : null };
}

function broadcastAll(data) {
  const msg = JSON.stringify(data);
  for (const ws of online.keys()) if (ws.readyState === 1) ws.send(msg);
}

function broadcastUsers() {
  broadcastAll({ type: 'users', users: [...online.values()].map(publicUser) });
}

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw); } catch { return; }

    if (data.type === 'register') {
      const nick = String(data.nick || '').trim().slice(0, 20);
      const pass = String(data.pass || '');
      if (nick.length < 2) return ws.send(JSON.stringify({ type: 'auth_error', text: 'Юзернейм слишком короткий' }));
      if (pass.length < 3) return ws.send(JSON.stringify({ type: 'auth_error', text: 'Пароль минимум 3 символа' }));
      if (accounts.has(nick)) return ws.send(JSON.stringify({ type: 'auth_error', text: 'Юзернейм занят' }));

      accounts.set(nick, { passHash: hash(pass), avatar: data.avatar || null });
      saveAccounts();

      const token = crypto.randomBytes(16).toString('hex');
      sessions.set(token, nick);
      ws.send(JSON.stringify({ type: 'auth_ok', nick, token }));
      return;
    }

    if (data.type === 'login') {
      const login = String(data.login || '').trim();
      const pass = String(data.pass || '');
      const nick = findUsernameByLogin(login);
      if (!nick) return ws.send(JSON.stringify({ type: 'auth_error', text: 'Аккаунт не найден' }));
      const acc = accounts.get(nick);
      if (acc.passHash !== hash(pass)) return ws.send(JSON.stringify({ type: 'auth_error', text: 'Неверный пароль' }));

      const token = crypto.randomBytes(16).toString('hex');
      sessions.set(token, nick);
      ws.send(JSON.stringify({ type: 'auth_ok', nick, token }));
      return;
    }

    if (data.type === 'resume') {
      const nick = sessions.get(String(data.token || ''));
      if (!nick) return ws.send(JSON.stringify({ type: 'auth_error', text: 'Сессия истекла, войди заново' }));
      ws.send(JSON.stringify({ type: 'auth_ok', nick, token: data.token }));
      return;
    }

    if (data.type === 'join') {
      const nick = String(data.nick || 'Аноним').slice(0, 20);
      online.set(ws, nick);
      broadcastUsers();
      broadcastAll({ type: 'system', chat: 'general', text: `${nick} зашёл в чат` });
      ws.send(JSON.stringify({
        type: 'history',
        chat: 'general',
        messages: history.filter(m => m.chat === 'general').slice(-100)
      }));
      ws.send(JSON.stringify({
        type: 'history',
        chat: 'fav:' + nick,
        messages: history.filter(m => m.chat === 'fav:' + nick).slice(-100)
      }));
      return;
    }

    if (data.type === 'message') {
      const from = online.get(ws) || 'Аноним';
      const text = String(data.text || '').slice(0, 500);
      if (!text.trim()) return;

      const chat = data.chat === 'general' ? 'general' : data.chat;
      const msg = { type: 'message', chat, from, text, time: Date.now() };
      history.push(msg);
      if (history.length > 500) history.shift();

      if (chat === 'general') {
        broadcastAll(msg);
      } else if (chat.startsWith('fav:')) {
        ws.send(JSON.stringify(msg));
      } else {
        const recipients = new Set(chat.replace('dm:', '').split('|'));
        for (const [sock, n] of online.entries()) {
          if (recipients.has(n) && sock.readyState === 1) sock.send(JSON.stringify(msg));
        }
      }
    }

    if (data.type === 'open_dm') {
      const from = online.get(ws);
      const to = String(data.to || '');
      if (!from || !to || from === to) return;
      const chat = dmKey(from, to);
      ws.send(JSON.stringify({
        type: 'history',
        chat,
        messages: history.filter(m => m.chat === chat).slice(-100)
      }));
    }

    if (data.type === 'open_fav') {
      const nick = online.get(ws);
      if (!nick) return;
      const chat = 'fav:' + nick;
      ws.send(JSON.stringify({
        type: 'history',
        chat,
        messages: history.filter(m => m.chat === chat).slice(-100)
      }));
    }

    if (data.type === 'set_avatar') {
      const nick = online.get(ws);
      if (!nick) return;
      const acc = accounts.get(nick);
      if (acc) {
        acc.avatar = data.avatar || null;
        saveAccounts();
        broadcastUsers();
      }
    }
  });

  ws.on('close', () => {
    const nick = online.get(ws);
    if (nick) {
      online.delete(ws);
      broadcastUsers();
      broadcastAll({ type: 'system', chat: 'general', text: `${nick} вышел` });
    }
  });
});

loadAccounts();
server.listen(PORT, () => {
  console.log(`Светограм запущен: http://localhost:${PORT}`);
});