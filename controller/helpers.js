import crypto from 'crypto';
import { GrpcSessionService } from '../grpc/session/index.js';
import { GrpcProviderService, GrpcProviderInAgentService } from '../grpc/provider/index.js';
import { GrpcAgentService } from '../grpc/agent/index.js';
import { getPlayer } from '../grpc/player/function/index.js';
import { getGameType } from '../grpc/game/function/index.js';
import { SetAsync, GetAsync } from '../utilis/db/redis/index.js';

export const PROVIDER_PREFIX = 'gls';

export async function findSession(token) {
  if (!token) return null;
  const cacheKey = `gls:session:token:${token}`;
  const cached = await GetAsync(cacheKey);
  if (cached) return JSON.parse(cached);
  const session = await GrpcSessionService.FindOne({ where: { s_id: token, provider_prefix: PROVIDER_PREFIX } });
  if (session) await SetAsync(cacheKey, JSON.stringify(session), 'EX', 180);
  return session;
}

export async function getProviderArgs({ providerId, agentId, playerApi }) {
  const cacheKey = `gls:providerInAgent:${playerApi}`;
  const cached = await GetAsync(cacheKey);
  if (cached) return JSON.parse(cached);
  const args = await GrpcProviderInAgentService.FindOneArgOnly({ where: { provider_id: providerId, agent_id: agentId } });
  if (args) await SetAsync(cacheKey, JSON.stringify(args), 'EX', 18000);
  return args;
}

export function computeSignature(timestamp, operatorId, secretKey) {
  return crypto.createHmac('sha256', secretKey).update(`${timestamp}${operatorId}`).digest('hex');
}

export async function findProvider() {
  const cacheKey = `provider:${PROVIDER_PREFIX}`;
  const cached = await GetAsync(cacheKey);
  if (cached) return JSON.parse(cached);
  const provider = await GrpcProviderService.FindOne({ where: { prefix: PROVIDER_PREFIX, status: 'active' } });
  if (provider) await SetAsync(cacheKey, JSON.stringify(provider), 'EX', 1200);
  return provider;
}

export async function findAgent(agentId) {
  if (!agentId) return null;
  const cacheKey = `agent:${agentId}`;
  const cached = await GetAsync(cacheKey);
  if (cached) return JSON.parse(cached);
  const agent = await GrpcAgentService.FindOne({ where: { id: agentId }, options: { relations: ['tree'] } });
  if (agent) await SetAsync(cacheKey, JSON.stringify(agent), 'EX', 1200);
  return agent;
}

export async function findGame(gameId) {
  if (!gameId) return null;
  const cacheKey = `gls:games:${gameId}`;
  const cached = await GetAsync(cacheKey);
  if (cached) return JSON.parse(cached);
  const game = await getGameType({ prefix: PROVIDER_PREFIX, code: String(gameId) });
  if (game) await SetAsync(cacheKey, JSON.stringify(game), 'EX', 600);
  return game;
}

export async function findPlayerWallet(playerApi, currency) {
  if (!playerApi) return null;
  const player = await getPlayer({ player_api: playerApi, currency });
  if (!player) return null;
  const wallet = player.wallet?.[0] || null;
  if (!wallet) return null;
  return { player, wallet };
}

export function checkMaintenance(agent) {
  if (process.env.MAINTENANCE_AGENT !== 'migrate_off' && agent) {
    return process.env.MAINTENANCE_AGENT === agent.prefix;
  }
  return false;
}

export async function updateSession({ playerApi, newSId }) {
  return GrpcSessionService.Update({
    where: { player_api: playerApi, provider_prefix: PROVIDER_PREFIX },
    update: { s_id: newSId }
  });
}

export function setupContext(req, { session, player, wallet, agent, provider, game }) {
  if (session !== undefined) req.session = session;
  if (player !== undefined) req.player = player;
  if (wallet !== undefined) req.wallet = wallet;
  if (agent !== undefined) req.agent = agent;
  if (provider !== undefined) req.provider = provider;
  if (game !== undefined) req.game = game;
}
