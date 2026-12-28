import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';
const MAX_PLAYERS_PER_ROOM = 10;
const MAX_PROPS_PER_ROOM = 120;
const MAX_CHAT_HISTORY = 40;
const HEARTBEAT_MS = 25000;

const ALLOWED_VEHICLES = new Set([
  'herbst1934',
  'sedan',
  'coupe',
  'hypercar',
  'pickup',
  'wagon',
  'muscle',
  'suv',
  'van',
  'truck',
]);
const ALLOWED_PAINTS = new Set(['slate', 'crimson', 'ochre', 'pearl', 'forest', 'obsidian']);
const ALLOWED_PROPS = new Set(['cone', 'tire', 'barrel', 'crate', 'dummy', 'barrier', 'concrete', 'steel']);
const ALLOWED_MODES = new Set(['single', 'row', 'pyramid']);
const ALLOWED_MAPS = new Set(['proving', 'mountain']);
const ALLOWED_REGIONS = new Set(['EU', 'NA', 'SA', 'AS', 'AF', 'OC', 'GL']);

interface UserAccount {
  username: string;
  passwordHash: string; // simple stored pass
  createdAt: number;
  friends: string[]; // usernames
  friendRequests: string[]; // incoming usernames
}

interface PlayerCarState {
  px: number;
  py: number;
  pz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  vx: number;
  vy: number;
  vz: number;
  avx: number;
  avy: number;
  avz: number;
  wc: [number, number, number, number];
  ws: [number, number, number, number];
  wst: [number, number, number, number];
  brake: boolean;
  reverse: boolean;
  damage: number;
  engineDamage: number;
  stalled: boolean;
  deform?: number[];
}

interface RoomPlayer {
  id: string;
  name: string;
  vehicleId: string;
  paintId: string;
  region: string;
  slotIndex: number;
  ws: WebSocket;
  state: PlayerCarState | null;
  lastStateAt: number;
  lastImpactAt: number;
  lastChatAt: number;
}

interface RoomPropEntry {
  id: string;
  kind: string;
  mode: string;
  x: number;
  z: number;
  yaw: number;
  mass: number;
  ownerId: string;
}

interface ChatEntry {
  id: string;
  playerId: string;
  name: string;
  text: string;
  at: number;
}

interface Room {
  id: string;
  title: string;
  mapId: 'proving' | 'mountain';
  isPublic: boolean;
  createdAt: number;
  players: Map<string, RoomPlayer>;
  props: RoomPropEntry[];
  chat: ChatEntry[];
  nextSlot: number;
}

interface AliveWebSocket extends WebSocket {
  isAlive?: boolean;
}

const users = new Map<string, UserAccount>();
const activeSessions = new Map<string, string>(); // token -> username
const userSockets = new Map<string, Set<WebSocket>>(); // username -> Set<ws>
const rooms = new Map<string, Room>();
const lobbySubscribers = new Set<WebSocket>();
let nextPlayerSeq = 1;
let nextPropSeq = 1;
let nextChatSeq = 1;

function sanitizeUsername(raw: unknown): string {
  const s = String(raw ?? '')
    .trim()
    .replace(/[\r\n\t<>@]/g, '')
    .slice(0, 20);
  return s;
}

function sanitizeName(raw: unknown): string {
  const cleaned = String(raw ?? '')
    .replace(/[\r\n\t<>]/g, '')
    .trim()
    .slice(0, 20);
  return cleaned || `Пилот ${nextPlayerSeq}`;
}

function sanitizeRoomId(raw: unknown): string {
  const s = String(raw ?? 'main')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 24);
  return s || 'main';
}

function sanitizeRoomTitle(raw: unknown, fallbackId: string): string {
  const cleaned = String(raw ?? '')
    .replace(/[\r\n\t<>]/g, '')
    .trim()
    .slice(0, 28);
  return cleaned || fallbackId;
}

function sanitizeRegion(raw: unknown): string {
  const code = String(raw ?? 'GL').toUpperCase().trim();
  return ALLOWED_REGIONS.has(code) ? code : 'GL';
}

function sanitizeMapId(raw: unknown): 'proving' | 'mountain' {
  const m = String(raw ?? 'proving');
  return ALLOWED_MAPS.has(m) ? (m as 'proving' | 'mountain') : 'proving';
}

function sanitizeChat(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\r\n\t]/g, ' ')
    .trim()
    .slice(0, 160);
}

function finiteNum(v: unknown, fallback = 0, limit = 10000): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  if (n > limit) return limit;
  if (n < -limit) return -limit;
  return n;
}

function getOrCreateRoom(
  roomId: string,
  title?: string,
  mapId?: 'proving' | 'mountain',
  isPublic = true,
): Room {
  let room = rooms.get(roomId);
  if (!room) {
    room = {
      id: roomId,
      title: sanitizeRoomTitle(title, roomId),
      mapId: mapId ?? 'proving',
      isPublic,
      createdAt: Date.now(),
      players: new Map(),
      props: [],
      chat: [],
      nextSlot: 0,
    };
    rooms.set(roomId, room);
  }
  return room;
}

function safeSend(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcast(room: Room, payload: unknown, excludeId?: string): void {
  const msg = JSON.stringify(payload);
  for (const [id, p] of room.players) {
    if (id === excludeId) continue;
    if (p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(msg);
    }
  }
}

function notifyUser(username: string, payload: unknown): void {
  const set = userSockets.get(username);
  if (!set) return;
  const msg = JSON.stringify(payload);
  for (const ws of set) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(msg);
    }
  }
}

function serializePlayer(p: RoomPlayer) {
  return {
    id: p.id,
    name: p.name,
    vehicleId: p.vehicleId,
    paintId: p.paintId,
    region: p.region,
    slotIndex: p.slotIndex,
    state: p.state,
  };
}

function serializePublicRooms() {
  const list = Array.from(rooms.values())
    .filter((r) => r.players.size > 0 && r.isPublic)
    .sort((a, b) => b.players.size - a.players.size || b.createdAt - a.createdAt)
    .map((r) => {
      const playerArr = Array.from(r.players.values());
      const regions = Array.from(new Set(playerArr.map((p) => p.region)));
      return {
        id: r.id,
        title: r.title,
        mapId: r.mapId,
        count: playerArr.length,
        max: MAX_PLAYERS_PER_ROOM,
        regions,
        hostName: playerArr[0]?.name ?? 'Пилот',
        players: playerArr.map((p) => ({
          name: p.name,
          vehicleId: p.vehicleId,
          region: p.region,
        })),
        createdAt: r.createdAt,
      };
    });
  return list;
}

function broadcastLobbyRooms(): void {
  if (lobbySubscribers.size === 0) return;
  const payload = JSON.stringify({ type: 'rooms:list', rooms: serializePublicRooms() });
  for (const ws of lobbySubscribers) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    } else {
      lobbySubscribers.delete(ws);
    }
  }
}

function getUserProfileData(account: UserAccount) {
  const onlineFriends = account.friends.map((friendName) => {
    const friendAcc = users.get(friendName);
    const isOnline = Boolean(userSockets.get(friendName)?.size);
    // find current room of friend if online
    let currentRoomId: string | null = null;
    let currentRoomTitle: string | null = null;
    if (isOnline) {
      for (const r of rooms.values()) {
        for (const p of r.players.values()) {
          if (p.name.toLowerCase() === friendName.toLowerCase()) {
            currentRoomId = r.id;
            currentRoomTitle = r.title;
            break;
          }
        }
        if (currentRoomId) break;
      }
    }
    return {
      username: friendName,
      isOnline,
      currentRoomId,
      currentRoomTitle,
    };
  });

  return {
    username: account.username,
    friends: onlineFriends,
    incomingRequests: account.friendRequests,
  };
}

function broadcastFriendsUpdate(username: string) {
  const acc = users.get(username);
  if (!acc) return;
  notifyUser(username, {
    type: 'auth:profile',
    profile: getUserProfileData(acc),
  });
}

function clampDeform(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const len = Math.min(raw.length - (raw.length % 4), 1456);
  if (len <= 0) return [];
  const out = new Array<number>(len);
  for (let i = 0; i < len; i += 4) {
    const idx = Math.floor(Number(raw[i]));
    if (!Number.isFinite(idx) || idx < 0 || idx >= 364) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
      continue;
    }
    out[i] = idx;
    out[i + 1] = Math.round(finiteNum(raw[i + 1], 0, 2200));
    out[i + 2] = Math.round(finiteNum(raw[i + 2], 0, 2200));
    out[i + 3] = Math.round(finiteNum(raw[i + 3], 0, 2200));
  }
  return out;
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/rooms', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json({ rooms: serializePublicRooms(), serverTime: Date.now() });
  });

  // REST Auth / Registration endpoints
  app.post('/api/auth/register', (req, res) => {
    const username = sanitizeUsername(req.body.username);
    const password = String(req.body.password ?? '');
    if (username.length < 2) {
      return res.status(400).json({ error: 'Имя пользователя должно содержать от 2 символов.' });
    }
    if (password.length < 4) {
      return res.status(400).json({ error: 'Пароль должен содержать не менее 4 символов.' });
    }
    const lower = username.toLowerCase();
    if (users.has(lower)) {
      return res.status(400).json({ error: 'Такое имя пользователя уже занято.' });
    }

    const account: UserAccount = {
      username,
      passwordHash: password,
      createdAt: Date.now(),
      friends: [],
      friendRequests: [],
    };
    users.set(lower, account);

    const token = `tok_${Math.random().toString(36).slice(2)}_${Date.now()}`;
    activeSessions.set(token, lower);

    res.json({ token, profile: getUserProfileData(account) });
  });

  app.post('/api/auth/login', (req, res) => {
    const username = sanitizeUsername(req.body.username);
    const password = String(req.body.password ?? '');
    const lower = username.toLowerCase();
    const account = users.get(lower);
    if (!account || account.passwordHash !== password) {
      return res.status(401).json({ error: 'Неверное имя пользователя или пароль.' });
    }

    const token = `tok_${Math.random().toString(36).slice(2)}_${Date.now()}`;
    activeSessions.set(token, lower);

    res.json({ token, profile: getUserProfileData(account) });
  });

  app.post('/api/auth/verify', (req, res) => {
    const token = String(req.body.token ?? '');
    const lower = activeSessions.get(token);
    if (!lower) {
      return res.status(401).json({ error: 'Сессия недействительна.' });
    }
    const account = users.get(lower);
    if (!account) {
      return res.status(401).json({ error: 'Аккаунт не найден.' });
    }
    res.json({ profile: getUserProfileData(account) });
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const aws = client as AliveWebSocket;
      if (aws.isAlive === false) {
        aws.terminate();
        continue;
      }
      aws.isAlive = false;
      aws.ping();
    }
  }, HEARTBEAT_MS);

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  wss.on('connection', (ws: AliveWebSocket) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    let currentUsername: string | null = null;
    let currentRoom: Room | null = null;
    let player: RoomPlayer | null = null;

    const leaveCurrentRoom = () => {
      if (!currentRoom || !player) return;
      currentRoom.players.delete(player.id);
      broadcast(currentRoom, { type: 'player:left', id: player.id }, player.id);
      if (currentRoom.players.size === 0) {
        rooms.delete(currentRoom.id);
      }
      currentRoom = null;
      player = null;
      broadcastLobbyRooms();
      if (currentUsername) broadcastFriendsUpdate(currentUsername);
    };

    const cleanupSocket = () => {
      lobbySubscribers.delete(ws);
      leaveCurrentRoom();
      if (currentUsername) {
        const set = userSockets.get(currentUsername);
        if (set) {
          set.delete(ws);
          if (set.size === 0) userSockets.delete(currentUsername);
        }
        broadcastFriendsUpdate(currentUsername);
      }
    };

    ws.on('message', (data) => {
      ws.isAlive = true;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      const type = String(msg.type ?? '');

      if (type === 'ping') {
        safeSend(ws, { type: 'pong', t: finiteNum(msg.t, Date.now(), 1e15) });
        return;
      }

      if (type === 'auth:bind') {
        const token = String(msg.token ?? '');
        const lower = activeSessions.get(token);
        if (lower) {
          currentUsername = lower;
          let set = userSockets.get(lower);
          if (!set) {
            set = new Set();
            userSockets.set(lower, set);
          }
          set.add(ws);
          const acc = users.get(lower);
          if (acc) {
            safeSend(ws, { type: 'auth:profile', profile: getUserProfileData(acc) });
          }
          broadcastFriendsUpdate(lower);
        }
        return;
      }

      if (type === 'friend:add') {
        if (!currentUsername) return;
        const targetRaw = sanitizeUsername(msg.friendName);
        const targetLower = targetRaw.toLowerCase();
        const acc = users.get(currentUsername);
        const targetAcc = users.get(targetLower);
        if (!acc || !targetAcc) {
          safeSend(ws, { type: 'friend:error', message: 'Пользователь не найден.' });
          return;
        }
        if (targetLower === currentUsername) {
          safeSend(ws, { type: 'friend:error', message: 'Нельзя добавить себя в друзья.' });
          return;
        }
        if (acc.friends.includes(targetAcc.username)) {
          safeSend(ws, { type: 'friend:error', message: 'Этот игрок уже у вас в друзьях.' });
          return;
        }
        if (!targetAcc.friendRequests.includes(acc.username)) {
          targetAcc.friendRequests.push(acc.username);
        }
        broadcastFriendsUpdate(targetAcc.username);
        safeSend(ws, { type: 'friend:success', message: `Запрос отправлен игроку ${targetAcc.username}.` });
        return;
      }

      if (type === 'friend:accept') {
        if (!currentUsername) return;
        const targetRaw = sanitizeUsername(msg.friendName);
        const targetLower = targetRaw.toLowerCase();
        const acc = users.get(currentUsername);
        const targetAcc = users.get(targetLower);
        if (!acc || !targetAcc) return;

        acc.friendRequests = acc.friendRequests.filter((n) => n.toLowerCase() !== targetLower);
        if (!acc.friends.includes(targetAcc.username)) acc.friends.push(targetAcc.username);
        if (!targetAcc.friends.includes(acc.username)) targetAcc.friends.push(acc.username);

        broadcastFriendsUpdate(acc.username);
        broadcastFriendsUpdate(targetAcc.username);
        return;
      }

      if (type === 'friend:remove') {
        if (!currentUsername) return;
        const targetRaw = sanitizeUsername(msg.friendName);
        const targetLower = targetRaw.toLowerCase();
        const acc = users.get(currentUsername);
        const targetAcc = users.get(targetLower);
        if (!acc) return;

        acc.friends = acc.friends.filter((n) => n.toLowerCase() !== targetLower);
        if (targetAcc) {
          targetAcc.friends = targetAcc.friends.filter((n) => n.toLowerCase() !== currentUsername);
          broadcastFriendsUpdate(targetAcc.username);
        }
        broadcastFriendsUpdate(acc.username);
        return;
      }

      if (type === 'lobby:subscribe') {
        lobbySubscribers.add(ws);
        safeSend(ws, { type: 'rooms:list', rooms: serializePublicRooms() });
        return;
      }

      if (type === 'lobby:unsubscribe') {
        lobbySubscribers.delete(ws);
        return;
      }

      if (type === 'room:join') {
        leaveCurrentRoom();
        const roomId = sanitizeRoomId(msg.roomId);
        const requestedTitle = typeof msg.title === 'string' ? msg.title : roomId;
        const requestedMap = sanitizeMapId(msg.mapId);
        const isPublic = msg.isPublic !== false;
        const room = getOrCreateRoom(roomId, requestedTitle, requestedMap, isPublic);
        if (room.players.size >= MAX_PLAYERS_PER_ROOM) {
          safeSend(ws, { type: 'room:error', message: 'Комната заполнена (максимум 10 игроков).' });
          return;
        }
        const id = `p_${nextPlayerSeq++}_${Math.random().toString(36).slice(2, 6)}`;
        const vehicleId = ALLOWED_VEHICLES.has(String(msg.vehicleId)) ? String(msg.vehicleId) : 'herbst1934';
        const paintId = ALLOWED_PAINTS.has(String(msg.paintId)) ? String(msg.paintId) : 'forest';
        const region = sanitizeRegion(msg.region);
        const slotIndex = room.nextSlot++ % 16;
        const playerName = sanitizeName(msg.name);

        player = {
          id,
          name: playerName,
          vehicleId,
          paintId,
          region,
          slotIndex,
          ws,
          state: null,
          lastStateAt: 0,
          lastImpactAt: 0,
          lastChatAt: 0,
        };
        currentRoom = room;
        room.players.set(id, player);

        safeSend(ws, {
          type: 'room:init',
          roomId: room.id,
          title: room.title,
          mapId: room.mapId,
          selfId: id,
          slotIndex,
          players: Array.from(room.players.values()).map(serializePlayer),
          props: room.props,
          chat: room.chat,
        });
        broadcast(room, { type: 'player:joined', player: serializePlayer(player) }, id);
        broadcastLobbyRooms();
        if (currentUsername) broadcastFriendsUpdate(currentUsername);
        return;
      }

      if (!currentRoom || !player) return;

      if (type === 'room:leave') {
        leaveCurrentRoom();
        return;
      }

      if (type === 'room:map') {
        const nextMap = sanitizeMapId(msg.mapId);
        if (currentRoom.mapId !== nextMap) {
          currentRoom.mapId = nextMap;
          broadcast(currentRoom, { type: 'room:map', mapId: nextMap, byId: player.id }, player.id);
          broadcastLobbyRooms();
        }
        return;
      }

      if (type === 'player:update') {
        let changed = false;
        if (typeof msg.name === 'string') {
          player.name = sanitizeName(msg.name);
          changed = true;
        }
        if (typeof msg.vehicleId === 'string' && ALLOWED_VEHICLES.has(msg.vehicleId)) {
          player.vehicleId = msg.vehicleId;
          changed = true;
        }
        if (typeof msg.paintId === 'string' && ALLOWED_PAINTS.has(msg.paintId)) {
          player.paintId = msg.paintId;
          changed = true;
        }
        if (typeof msg.region === 'string') {
          player.region = sanitizeRegion(msg.region);
          changed = true;
        }
        if (changed) {
          broadcast(
            currentRoom,
            {
              type: 'player:updated',
              id: player.id,
              name: player.name,
              vehicleId: player.vehicleId,
              paintId: player.paintId,
              region: player.region,
            },
            player.id,
          );
          broadcastLobbyRooms();
        }
        return;
      }

      if (type === 'car:state') {
        const now = Date.now();
        if (now - player.lastStateAt < 35) return;
        player.lastStateAt = now;

        const wcRaw = Array.isArray(msg.wc) ? msg.wc : [0, 0, 0, 0];
        const wsRaw = Array.isArray(msg.ws) ? msg.ws : [0, 0, 0, 0];
        const wstRaw = Array.isArray(msg.wst) ? msg.wst : [0, 0, 0, 0];
        const deform = clampDeform(msg.deform);

        const state: PlayerCarState = {
          px: finiteNum(msg.px, 0, 220),
          py: finiteNum(msg.py, 0.7, 60),
          pz: finiteNum(msg.pz, -24, 220),
          qx: finiteNum(msg.qx, 0, 1.1),
          qy: finiteNum(msg.qy, 0, 1.1),
          qz: finiteNum(msg.qz, 0, 1.1),
          qw: finiteNum(msg.qw, 1, 1.1),
          vx: finiteNum(msg.vx, 0, 100),
          vy: finiteNum(msg.vy, 0, 100),
          vz: finiteNum(msg.vz, 0, 100),
          avx: finiteNum(msg.avx, 0, 30),
          avy: finiteNum(msg.avy, 0, 30),
          avz: finiteNum(msg.avz, 0, 30),
          wc: [
            finiteNum(wcRaw[0], 0, 0.6),
            finiteNum(wcRaw[1], 0, 0.6),
            finiteNum(wcRaw[2], 0, 0.6),
            finiteNum(wcRaw[3], 0, 0.6),
          ],
          ws: [
            finiteNum(wsRaw[0], 0, 1e6),
            finiteNum(wsRaw[1], 0, 1e6),
            finiteNum(wsRaw[2], 0, 1e6),
            finiteNum(wsRaw[3], 0, 1e6),
          ],
          wst: [
            finiteNum(wstRaw[0], 0, 1.2),
            finiteNum(wstRaw[1], 0, 1.2),
            finiteNum(wstRaw[2], 0, 1.2),
            finiteNum(wstRaw[3], 0, 1.2),
          ],
          brake: Boolean(msg.brake),
          reverse: Boolean(msg.reverse),
          damage: finiteNum(msg.damage, 0, 1),
          engineDamage: finiteNum(msg.engineDamage, 0, 1),
          stalled: Boolean(msg.stalled),
          deform,
        };
        if (deform !== undefined) {
          player.state = state;
        } else {
          state.deform = player.state?.deform;
          player.state = state;
        }
        broadcast(
          currentRoom,
          {
            type: 'car:state',
            id: player.id,
            ...state,
            deform,
          },
          player.id,
        );
        return;
      }

      if (type === 'car:repair') {
        if (player.state) {
          player.state.damage = 0;
          player.state.engineDamage = 0;
          player.state.stalled = false;
          player.state.deform = [];
        }
        broadcast(currentRoom, { type: 'car:repair', id: player.id }, player.id);
        return;
      }

      if (type === 'car:impact') {
        const now = Date.now();
        if (now - player.lastImpactAt < 45) return;
        player.lastImpactAt = now;
        const targetId = String(msg.targetId ?? '');
        const target = currentRoom.players.get(targetId);
        if (!target || target.id === player.id) return;
        safeSend(target.ws, {
          type: 'car:impact',
          fromId: player.id,
          fromMass: finiteNum(msg.fromMass, 1400, 8000),
          cx: finiteNum(msg.cx, 0, 220),
          cy: finiteNum(msg.cy, 0.7, 60),
          cz: finiteNum(msg.cz, -24, 220),
          nx: finiteNum(msg.nx, 0, 1.1),
          ny: finiteNum(msg.ny, 0, 1.1),
          nz: finiteNum(msg.nz, 1, 1.1),
          speed: finiteNum(msg.speed, 0, 80),
        });
        return;
      }

      if (type === 'prop:spawn') {
        const kind = String(msg.kind ?? '');
        const mode = String(msg.mode ?? 'single');
        if (!ALLOWED_PROPS.has(kind) || !ALLOWED_MODES.has(mode)) return;
        const prop: RoomPropEntry = {
          id: `pr_${nextPropSeq++}`,
          kind,
          mode,
          x: finiteNum(msg.x, 0, 180),
          z: finiteNum(msg.z, 0, 180),
          yaw: finiteNum(msg.yaw, 0, Math.PI * 4),
          mass: finiteNum(msg.mass, 4, 20000),
          ownerId: player.id,
        };
        currentRoom.props.push(prop);
        if (currentRoom.props.length > MAX_PROPS_PER_ROOM) {
          currentRoom.props.shift();
        }
        broadcast(currentRoom, { type: 'prop:spawn', prop }, player.id);
        return;
      }

      if (type === 'prop:clear') {
        currentRoom.props = [];
        broadcast(currentRoom, { type: 'prop:clear', byId: player.id }, player.id);
        return;
      }

      if (type === 'chat:msg') {
        const now = Date.now();
        if (now - player.lastChatAt < 350) return;
        const text = sanitizeChat(msg.text);
        if (!text) return;
        player.lastChatAt = now;
        const entry: ChatEntry = {
          id: `c_${nextChatSeq++}`,
          playerId: player.id,
          name: player.name,
          text,
          at: now,
        };
        currentRoom.chat.push(entry);
        if (currentRoom.chat.length > MAX_CHAT_HISTORY) {
          currentRoom.chat.shift();
        }
        broadcast(currentRoom, { type: 'chat:msg', entry });
      }
    });

    ws.on('close', cleanupSocket);
    ws.on('error', cleanupSocket);
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Полигон сервер запущен на http://localhost:${PORT} (WS /ws)`);
  });
}

startServer().catch((err) => {
  console.error('Ошибка запуска сервера:', err);
  process.exit(1);
});
