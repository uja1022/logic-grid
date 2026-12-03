// Vercel function for every /api/* route (see vercel.json); static files are served from public/.
import {createGameHandler} from '../server.mjs';
import {pgRepository, neonQuery, ensureSchema} from '../pg-store.mjs';
const query = await neonQuery();
await ensureSchema(query);
export default createGameHandler({repo: pgRepository(query), secure: true,
  // The socket belongs to Vercel's proxy, which sets x-real-ip to the client address.
  clientIp: req => req.headers['x-real-ip'] || req.socket.remoteAddress || 'unknown'});
