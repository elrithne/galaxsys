import Decimal from 'decimal.js';
import * as JsonWebToken from '../utilis/jwt.js';
import { v5 as uuidv5 } from 'uuid';
import { SetAsync, GetAsync } from '../utilis/db/redis/index.js';
import * as Queue from '../utilis/queue/index.js';
import { UpdateWallet, CreateLogGames, CreateLogStatistic } from '../utilis/handlers/provider.js';
import { createTransaction } from '../utilis/handlers/transaction-manager.js';
import { glsResponse, GlsError, GLS_ERROR } from './errors.js';
import {
  findSession,
  getProviderArgs,
  computeSignature,
  findProvider,
  findAgent,
  findGame,
  findPlayerWallet,
  checkMaintenance,
  setupContext,
  updateSession
} from './helpers.js';

// ─── Operation Types ────────────────────────────────────────────────
const BET_OPERATION_TYPES = [1, 4, 7, 9, 11, 13, 15, 17, 19, 21, 23, 30, 34, 42, 45, 48, 51, 54, 57, 60, 77, 81];
const BET_NO_BALANCE_TYPES = [4, 30, 60];
const WIN_OPERATION_TYPES = [2, 5, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 31, 35, 38, 46, 78, 82];
const BETWIN_BET_OPERATION_TYPES = [1, 4, 7, 9, 11, 13, 15, 17, 19, 21, 23, 30, 34, 42, 45, 48, 51, 54, 57, 60, 77, 81, 83];
const BETWIN_WIN_OPERATION_TYPES = [2, 5, 6, 8, 9, 10, 12, 14, 16, 18, 20, 22, 24, 26, 31, 35, 46, 49, 52, 55, 58, 61, 68, 74, 78, 82, 84];
const CHARGE_OPERATION_TYPES = [27, 71];
const PROMO_WIN_OPERATION_TYPES = [26, 31, 35, 49, 52, 55, 68, 72, 74, 75, 76, 85];
const AMEND_WIN_OPERATION_TYPES = [37, 38, 1, 2];

// ─── allOrNone Helper ───────────────────────────────────────────────
function isNonDuplicateError(errorCode) {
  return errorCode !== GLS_ERROR.SUCCESS && errorCode !== GLS_ERROR.TX_ALREADY_EXISTS;
}

// ─── Route Handler ──────────────────────────────────────────────────
export const index = async (req, res, next) => {
  const path = req.path.toLowerCase();
  try {
    switch (path) {
      case '/authenticate': return await authenticate(req, res);
      case '/getbalance': return await getbalance(req, res);
      case '/bet': return await bet(req, res);
      case '/win': return await win(req, res);
      case '/betwin': return await betwin(req, res);
      case '/refund': return await refund(req, res);
      case '/amend': return await amend(req, res);
      case '/charge': return await charge(req, res);
      case '/promowin': return await promowin(req, res);
      case '/refreshtoken': return await refreshtoken(req, res);
      case '/checktxstatus': return await checktxstatus(req, res);
      default:
        throw new GlsError(GLS_ERROR.GENERAL_ERROR, { errorMessage: 'Unknown endpoint' });
    }
  } catch (error) {
    next(error);
  }
};

// ─── Authenticate ───────────────────────────────────────────────────
async function authenticate(req, res) {
  const { timestamp, signature, token, operatorId } = req.body;
  try {
    const recordSession = await findSession(token);
    if (!recordSession) throw new GlsError(GLS_ERROR.SESSION_NOT_FOUND, { timestamp, signature, errorMessage: 'Session Not Found' });

    const obj = await JsonWebToken.verifyByOnly({ sid: recordSession.s_id, key: 'gls' });
    if (!obj) throw new GlsError(GLS_ERROR.SESSION_EXPIRED, { timestamp, signature, errorMessage: 'Session Expired' });

    const providerArgs = await getProviderArgs({ providerId: recordSession.provider_id, agentId: recordSession.agent_id, playerApi: recordSession.player_api });
    const hash = computeSignature(timestamp, providerArgs.operatorId, providerArgs.secretKey);

    const pw = await findPlayerWallet(recordSession.player_api, recordSession.currency_from);
    const recordProvider = await findProvider();
    if (!recordProvider) throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, errorMessage: 'Provider Inactive' });
    if (providerArgs.operatorId !== String(operatorId)) throw new GlsError(GLS_ERROR.WRONG_OPERATOR_ID, { timestamp, signature, errorMessage: 'Wrong Operator id' });
    if (hash !== signature) throw new GlsError(GLS_ERROR.WRONG_CREDENTIALS, { timestamp, signature, errorMessage: 'Wrong signature' });

    const balance = new Decimal(pw?.wallet?.balance ?? 0);
    return glsResponse(res, {
      timestamp,
      signature: hash,
      errorCode: GLS_ERROR.SUCCESS,
      playerId: recordSession.player_api || pw.wallet.player_api,
      userName: recordSession.player_api || pw.wallet.player_api,
      currencyId: pw?.wallet?.currency || recordSession.currency_from,
      balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)),
      birthDate: '1991-01-01 00:00:00.000',
      firstName: recordSession.player_api || pw.wallet.player_api,
      lastName: 'AFB',
      gender: 1,
      email: `${recordSession.player_api || pw.wallet.player_api}@email.com`,
      isReal: process.env.NODE_ENV === 'production'
    });
  } catch (error) {
    if (error instanceof GlsError) throw error;
    console.error('[GLS authenticate]', error);
    throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, errorMessage: 'Internal server error' });
  }
}

// ─── GetBalance ─────────────────────────────────────────────────────
async function getbalance(req, res) {
  const { timestamp, signature, token, operatorId, playerId, currencyId } = req.body;
  try {
    const recordSession = await findSession(token);
    if (!recordSession) throw new GlsError(GLS_ERROR.SESSION_NOT_FOUND, { timestamp, signature, errorMessage: 'Session Not Found' });

    const obj = await JsonWebToken.verifyByOnly({ sid: recordSession.s_id, key: 'gls' });
    if (!obj) throw new GlsError(GLS_ERROR.SESSION_EXPIRED, { timestamp, signature, errorMessage: 'Session Expired' });

    const playerApi = recordSession.player_api;
    const currency = recordSession.currency_from;
    const pw = await findPlayerWallet(playerApi, currency);
    if (!pw) throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, errorMessage: 'Player Inactive' });

    const recordAgent = await findAgent(pw.wallet.agent_id);
    if (!recordAgent) throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, errorMessage: 'Player Inactive' });
    if (checkMaintenance(recordAgent)) throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, errorMessage: 'Provider Inactive' });

    const recordProvider = await findProvider();
    if (!recordProvider) throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, errorMessage: 'Provider Inactive' });

    if (currencyId && pw.wallet.currency?.toUpperCase() !== currencyId?.toUpperCase()) {
      throw new GlsError(GLS_ERROR.WRONG_CURRENCY_ID, { timestamp, signature, errorMessage: 'Wrong Currency Id' });
    }

    const providerArgs = await getProviderArgs({ providerId: recordSession.provider_id, agentId: recordSession.agent_id, playerApi });
    const hash = computeSignature(timestamp, providerArgs.operatorId, providerArgs.secretKey);

    if (providerArgs.operatorId !== String(operatorId)) throw new GlsError(GLS_ERROR.WRONG_OPERATOR_ID, { timestamp, signature, errorMessage: 'Wrong Operator id' });
    if (hash !== signature) throw new GlsError(GLS_ERROR.WRONG_CREDENTIALS, { timestamp, signature, errorMessage: 'Wrong API Credentials' });
    if (playerId && playerId !== playerApi) throw new GlsError(GLS_ERROR.WRONG_PLAYER_ID, { timestamp, signature, errorMessage: 'Wrong Player id' });

    const balance = new Decimal(pw.wallet.balance ?? 0);
    return glsResponse(res, {
      timestamp,
      signature,
      errorCode: GLS_ERROR.SUCCESS,
      balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)),
      currencyId: pw.wallet.currency
    });
  } catch (error) {
    if (error instanceof GlsError) throw error;
    console.error('[GLS getbalance]', error);
    throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, errorMessage: 'Internal server error' });
  }
}

// ─── Bet ────────────────────────────────────────────────────────────
async function bet(req, res) {
  const { timestamp, signature, operatorId, allOrNone } = req.body;
  let items = req.body.Items || req.body.items || [];
  try {
    const response = { timestamp, signature, errorCode: GLS_ERROR.SUCCESS, Items: [] };
    const committedTransactions = [];

    for (const item of items) {
      const { txId, roundId, token, info, metadata, betAmount, gameId, playerId, ignoreExpiry, currencyId, operationType, changeBalance } = item;

      const recordSession = await findSession(token);
      const playerApi = recordSession?.player_api || playerId;
      const currency = recordSession?.currency_from || currencyId;
      const pw = await findPlayerWallet(playerApi, currency);

      if (!pw) {
        response.Items.push({ externalTxId: txId, balance: Number(0).toFixed(4, Decimal.ROUND_DOWN), info, errorCode: GLS_ERROR.WRONG_PLAYER_ID, metadata });
        continue;
      }
      const balance = new Decimal(pw.wallet.balance);

      const isValid = changeBalance
        ? BET_OPERATION_TYPES.includes(Number(operationType))
        : BET_NO_BALANCE_TYPES.includes(Number(operationType));
      if (!isValid) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.INCORRECT_OPERATION_TYPE, metadata });
        continue;
      }

      if (!recordSession && !ignoreExpiry) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.SESSION_NOT_FOUND, metadata });
        continue;
      }

      const obj = recordSession ? await JsonWebToken.verifyByOnly({ sid: recordSession.s_id, key: 'gls' }) : null;
      if (!obj && !ignoreExpiry) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.SESSION_EXPIRED, metadata });
        continue;
      }

      if (currencyId && pw.wallet.currency?.toUpperCase() !== currencyId?.toUpperCase()) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.WRONG_CURRENCY_ID, metadata });
        continue;
      }

      const recordProvider = await findProvider();
      if (!recordProvider) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.GENERAL_ERROR, metadata });
        continue;
      }

      const providerArgs = await getProviderArgs({ providerId: recordProvider.id, agentId: pw.wallet.agent_id, playerApi });
      const hash = computeSignature(timestamp, providerArgs.operatorId, providerArgs.secretKey);

      if (providerArgs.operatorId !== String(operatorId)) {
        response.errorCode = GLS_ERROR.WRONG_OPERATOR_ID;
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.WRONG_OPERATOR_ID, metadata });
        continue;
      }

      if (hash !== signature) {
        response.errorCode = GLS_ERROR.WRONG_CREDENTIALS;
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.WRONG_CREDENTIALS, metadata });
        continue;
      }

      const recordAgent = await findAgent(pw.wallet.agent_id);
      if (checkMaintenance(recordAgent)) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.WRONG_CREDENTIALS, metadata });
        continue;
      }

      const recordGame = await findGame(gameId);
      if (!recordGame) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.GAME_NOT_FOUND, metadata });
        continue;
      }

      const ticket_id = `#GLS#${txId}`;
      const round_id = `#GLS#${roundId}`;
      const uuid = uuidv5(`${ticket_id}${round_id}`, process.env.ACCESS_KEY);

      const [count, countRollback] = await Promise.all([
        GetAsync(`statistics:#bet${ticket_id}`),
        GetAsync(`statistics:#rollback#payout${round_id}`)
      ]);

      if (count) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.TX_ALREADY_EXISTS, metadata });
        continue;
      }

      if (countRollback) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.TX_ALREADY_ROLLED_BACK, metadata });
        continue;
      }

      const amount = new Decimal(betAmount);
      const debitAmount = changeBalance ? amount : new Decimal(0);

      if (changeBalance && debitAmount.greaterThan(balance)) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.LOW_BALANCE, metadata });
        continue;
      }

      setupContext(req, { session: recordSession, player: pw.player, wallet: pw.wallet, agent: recordAgent, provider: recordProvider, game: recordGame });
      req.ticket_id = ticket_id;
      req.round_id = round_id;
      req.uuid = uuid;

      const tx = createTransaction(req);
      const recordWallet = await UpdateWallet({ req, amount: debitAmount, type: 'debit' });
      if (!recordWallet) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.LOW_BALANCE, metadata });
        continue;
      }
      tx.addWallet({ wallet: recordWallet, amount: debitAmount, type: 'debit' });

      const afterBalance = new Decimal(recordWallet.balance);
      const beforeBalance = afterBalance.plus(debitAmount.abs());

      const redisKey = `statistics:#bet${ticket_id}`;
      const redisLog = CreateLogStatistic({ req, beforeBalance, afterBalance, amount: debitAmount, type: 'bet' });
      const setRedis = await SetAsync(redisKey, JSON.stringify(redisLog), 'EX', 6000);
      if (!setRedis) { await tx.rollbackAll(); continue; }
      tx.addRedis(redisKey);

      const logGame = await Queue.logGame(CreateLogGames({ req, beforeBalance, afterBalance, amount: debitAmount, type: 'bet' }));
      if (logGame) tx.addLogGame(logGame);

      tx.commit();
      committedTransactions.push(tx);
      req.wallet = { ...req.wallet, balance: parseFloat(afterBalance) };

      response.Items.push({
        externalTxId: txId,
        balance: Number(afterBalance.toFixed(4, Decimal.ROUND_DOWN)),
        info,
        errorCode: GLS_ERROR.SUCCESS,
        metadata
      });
    }

    if (allOrNone && response.Items.some((i) => isNonDuplicateError(i.errorCode))) {
      for (const tx of committedTransactions) await tx.rollbackAll().catch(() => {});
      return glsResponse(res, { timestamp, signature, errorCode: GLS_ERROR.SUCCESS, Items: null });
    }

    return glsResponse(res, response);
  } catch (error) {
    if (error instanceof GlsError) throw error;
    console.error('[GLS bet]', error);
    throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, errorMessage: 'Internal server error' });
  }
}

// ─── Win ────────────────────────────────────────────────────────────
async function win(req, res) {
  const { timestamp, signature, operatorId, allOrNone } = req.body;
  let items = req.body.Items || req.body.items || [];
  try {
    const response = { timestamp, signature, errorCode: GLS_ERROR.SUCCESS, Items: [] };
    const committedTransactions = [];

    for (const item of items) {
      const { txId, betTxId, roundId, playerId, info, metadata, winAmount, gameId, operationType, currencyId: itemCurrencyId } = item;

      const ticket_id = `#GLS#${txId}`;
      const ticket_id_bet = `#GLS#${betTxId ?? roundId}`;
      const round_id = `#GLS#${roundId ?? txId}`;
      const uuid = uuidv5(`${ticket_id}${round_id}`, process.env.ACCESS_KEY);

      const [countBet, countBet2, countPayout] = await Promise.all([
        GetAsync(`statistics:#bet${ticket_id_bet}`),
        GetAsync(`statistics:#bet${round_id}`),
        GetAsync(`statistics:#result${ticket_id}`)
      ]);

      if ((!countBet && !countBet2) && betTxId) {
        response.Items.push({ externalTxId: txId, balance: Number(0).toFixed(4, Decimal.ROUND_DOWN), info, errorCode: GLS_ERROR.TX_NOT_FOUND, metadata });
        continue;
      }

      const playerApi = playerId;
      const currency = itemCurrencyId;
      const pw = await findPlayerWallet(playerApi, currency);
      if (!pw) {
        response.Items.push({ externalTxId: txId, balance: Number(0).toFixed(4, Decimal.ROUND_DOWN), info, errorCode: GLS_ERROR.WRONG_PLAYER_ID, metadata });
        continue;
      }
      const balance = new Decimal(pw.wallet.balance);

      if (!WIN_OPERATION_TYPES.includes(Number(operationType))) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.INCORRECT_OPERATION_TYPE, metadata });
        continue;
      }

      const recordGame = await findGame(gameId);
      if (!recordGame) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.GAME_NOT_FOUND, metadata });
        continue;
      }

      const recordProvider = await findProvider();
      if (!recordProvider) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.GENERAL_ERROR, metadata });
        continue;
      }

      const providerArgs = await getProviderArgs({ providerId: recordProvider.id, agentId: pw.wallet.agent_id, playerApi });
      const hash = computeSignature(timestamp, providerArgs.operatorId, providerArgs.secretKey);

      if (providerArgs.operatorId !== String(operatorId)) {
        response.errorCode = GLS_ERROR.WRONG_OPERATOR_ID;
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.WRONG_OPERATOR_ID, metadata });
        continue;
      }

      if (hash !== signature) {
        response.errorCode = GLS_ERROR.WRONG_CREDENTIALS;
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.WRONG_CREDENTIALS, metadata });
        continue;
      }

      const recordAgent = await findAgent(pw.wallet.agent_id);

      if (countPayout) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.TX_ALREADY_EXISTS, metadata });
        continue;
      }

      setupContext(req, { player: pw.player, wallet: pw.wallet, agent: recordAgent, provider: recordProvider, game: recordGame });
      req.ticket_id = ticket_id;
      req.round_id = round_id;
      req.uuid = uuid;

      const tx = createTransaction(req);
      const payout = new Decimal(winAmount);

      const recordWallet = await UpdateWallet({ req, amount: payout, type: 'credit' });
      if (!recordWallet) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.LOW_BALANCE, metadata });
        continue;
      }
      tx.addWallet({ wallet: recordWallet, amount: payout, type: 'credit' });

      const afterBalance = new Decimal(recordWallet.balance);
      const beforeBalance = afterBalance.minus(payout.abs());

      const redisKey = `statistics:#result${ticket_id}`;
      const redisLog = CreateLogStatistic({ req, beforeBalance, afterBalance, amount: payout, type: 'result' });
      const setRedis = await SetAsync(redisKey, JSON.stringify(redisLog), 'EX', 6000);
      if (!setRedis) { await tx.rollbackAll(); continue; }
      tx.addRedis(redisKey);

      const logGame = await Queue.logGame(CreateLogGames({ req, beforeBalance, afterBalance, amount: payout, type: 'result' }));
      if (logGame) tx.addLogGame(logGame);

      tx.commit();
      committedTransactions.push(tx);
      req.wallet = { ...req.wallet, balance: parseFloat(afterBalance) };

      response.Items.push({
        externalTxId: txId,
        balance: Number(afterBalance.toFixed(4, Decimal.ROUND_DOWN)),
        info,
        errorCode: GLS_ERROR.SUCCESS,
        metadata
      });
    }

    if (allOrNone && response.Items.some((i) => isNonDuplicateError(i.errorCode))) {
      for (const tx of committedTransactions) await tx.rollbackAll().catch(() => {});
      return glsResponse(res, { timestamp, signature, errorCode: GLS_ERROR.SUCCESS, Items: null });
    }

    return glsResponse(res, response);
  } catch (error) {
    if (error instanceof GlsError) throw error;
    console.error('[GLS win]', error);
    throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, errorMessage: 'Internal server error' });
  }
}

// ─── BetWin ─────────────────────────────────────────────────────────
async function betwin(req, res) {
  const { timestamp, signature, operatorId, allOrNone } = req.body;
  let items = req.body.Items || req.body.items || [];
  try {
    const response = { timestamp, signature, errorCode: GLS_ERROR.SUCCESS, Items: [] };
    const committedTransactions = [];

    for (const item of items) {
      const { token, playerId, txId, roundId, betAmount, winAmount, betInfo, winInfo, metadata, gameId, currencyId, ignoreExpiry, betOperationType, winOperationType, changeBalance } = item;

      const recordSession = await findSession(token);
      const playerApi = recordSession?.player_api || playerId;
      const currency = recordSession?.currency_from || currencyId;
      const pw = await findPlayerWallet(playerApi, currency);

      if (!pw) {
        response.Items.push({ externalTxId: txId, balance: Number(0).toFixed(4, Decimal.ROUND_DOWN), betInfo, winInfo, errorCode: GLS_ERROR.WRONG_PLAYER_ID, metadata });
        continue;
      }
      const balance = new Decimal(pw.wallet.balance);

      const isBetValid = changeBalance
        ? BETWIN_BET_OPERATION_TYPES.includes(Number(betOperationType))
        : BET_NO_BALANCE_TYPES.includes(Number(betOperationType));
      if (!isBetValid) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), betInfo, winInfo, errorCode: GLS_ERROR.INCORRECT_OPERATION_TYPE, metadata });
        continue;
      }

      if (!BETWIN_WIN_OPERATION_TYPES.includes(Number(winOperationType))) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), betInfo, winInfo, errorCode: GLS_ERROR.INCORRECT_OPERATION_TYPE, metadata });
        continue;
      }

      if (!recordSession && !ignoreExpiry) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), betInfo, winInfo, errorCode: GLS_ERROR.SESSION_NOT_FOUND, metadata });
        continue;
      }

      const obj = recordSession ? await JsonWebToken.verifyByOnly({ sid: recordSession.s_id, key: 'gls' }) : null;
      if (!obj && !ignoreExpiry) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), betInfo, winInfo, errorCode: GLS_ERROR.SESSION_EXPIRED, metadata });
        continue;
      }

      const recordProvider = await findProvider();
      if (!recordProvider) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), betInfo, winInfo, errorCode: GLS_ERROR.GENERAL_ERROR, metadata });
        continue;
      }

      const providerArgs = await getProviderArgs({ providerId: recordProvider.id, agentId: pw.wallet.agent_id, playerApi });
      const hash = computeSignature(timestamp, providerArgs.operatorId, providerArgs.secretKey);

      if (currencyId && pw.wallet.currency?.toUpperCase() !== currencyId?.toUpperCase()) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), betInfo, winInfo, errorCode: GLS_ERROR.WRONG_CURRENCY_ID, metadata });
        continue;
      }

      if (providerArgs.operatorId !== String(operatorId)) {
        response.errorCode = GLS_ERROR.WRONG_OPERATOR_ID;
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), betInfo, winInfo, errorCode: GLS_ERROR.WRONG_OPERATOR_ID, metadata });
        continue;
      }

      if (hash !== signature) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), betInfo, winInfo, errorCode: GLS_ERROR.WRONG_CREDENTIALS, metadata });
        continue;
      }

      const recordAgent = await findAgent(pw.wallet.agent_id);
      const recordGame = await findGame(gameId);
      if (!recordGame) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), betInfo, winInfo, errorCode: GLS_ERROR.GAME_NOT_FOUND, metadata });
        continue;
      }

      const ticket_id = `#GLS#${txId}`;
      const round_id = `#GLS#${roundId}`;
      const uuid = uuidv5(`${ticket_id}${round_id}`, process.env.ACCESS_KEY);

      const [countBet, countBet2, countPayout, countPayout2] = await Promise.all([
        GetAsync(`statistics:#bet${ticket_id}`),
        GetAsync(`statistics:#bet${round_id}`),
        GetAsync(`statistics:#result${ticket_id}`),
        GetAsync(`statistics:#result${round_id}`)
      ]);

      if (countBet && countBet2 && countPayout && countPayout2) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), betInfo, winInfo, errorCode: GLS_ERROR.TX_ALREADY_EXISTS, metadata });
        continue;
      }

      const betDecimal = new Decimal(betAmount);
      const debitAmount = changeBalance ? betDecimal : new Decimal(0);

      if (changeBalance && debitAmount.greaterThan(balance)) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), betInfo, winInfo, errorCode: GLS_ERROR.LOW_BALANCE, metadata });
        continue;
      }

      setupContext(req, { session: recordSession, player: pw.player, wallet: pw.wallet, agent: recordAgent, provider: recordProvider, game: recordGame });
      req.ticket_id = ticket_id;
      req.round_id = round_id;
      req.uuid = uuid;

      const tx = createTransaction(req);

      // BET: debit
      const betWallet = await UpdateWallet({ req, amount: debitAmount, type: 'debit' });
      if (!betWallet) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), betInfo, winInfo, errorCode: GLS_ERROR.LOW_BALANCE, metadata });
        continue;
      }
      tx.addWallet({ wallet: betWallet, amount: debitAmount, type: 'debit' });
      req.wallet = { ...req.wallet, balance: parseFloat(betWallet.balance) };

      const betAfter = new Decimal(betWallet.balance);
      const betBefore = betAfter.plus(debitAmount.abs());

      // WIN: credit
      const winDecimal = new Decimal(winAmount);
      const winWallet = await UpdateWallet({ req, amount: winDecimal, type: 'credit' });
      if (!winWallet) {
        await tx.rollbackAll();
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), betInfo, winInfo, errorCode: GLS_ERROR.LOW_BALANCE, metadata });
        continue;
      }
      tx.addWallet({ wallet: winWallet, amount: winDecimal, type: 'credit' });

      const afterBalance = new Decimal(winWallet.balance);
      const winBefore = afterBalance.minus(winDecimal.abs());

      // Redis & Logs
      const redisBet = `statistics:#bet${ticket_id}`;
      const redisRound = `statistics:#bet${round_id}`;
      const redisResult = `statistics:#result${ticket_id}`;
      const redisResultRound = `statistics:#result${round_id}`;

      const logBet = CreateLogStatistic({ req, beforeBalance: betBefore, afterBalance: betAfter, amount: debitAmount, type: 'bet' });
      const logResult = CreateLogStatistic({ req, beforeBalance: winBefore, afterBalance, amount: winDecimal, type: 'result' });

      await Promise.all([
        SetAsync(redisBet, JSON.stringify(logBet), 'EX', 6000),
        SetAsync(redisRound, JSON.stringify(logBet), 'EX', 6000),
        SetAsync(redisResult, JSON.stringify(logResult), 'EX', 6000),
        SetAsync(redisResultRound, JSON.stringify(logResult), 'EX', 6000)
      ]);
      tx.addRedis(redisBet);
      tx.addRedis(redisRound);
      tx.addRedis(redisResult);
      tx.addRedis(redisResultRound);

      const logGameBet = await Queue.logGame(CreateLogGames({ req, beforeBalance: betBefore, afterBalance: betAfter, amount: debitAmount, type: 'bet' }));
      if (logGameBet) tx.addLogGame(logGameBet);

      const logGameWin = await Queue.logGame(CreateLogGames({ req, beforeBalance: winBefore, afterBalance, amount: winDecimal, type: 'result' }));
      if (logGameWin) tx.addLogGame(logGameWin);

      tx.commit();
      committedTransactions.push(tx);
      req.wallet = { ...req.wallet, balance: parseFloat(afterBalance) };

      response.Items.push({
        externalTxId: txId,
        balance: Number(afterBalance.toFixed(4, Decimal.ROUND_DOWN)),
        betInfo,
        winInfo,
        errorCode: GLS_ERROR.SUCCESS,
        metadata
      });
    }

    if (allOrNone && response.Items.some((i) => isNonDuplicateError(i.errorCode))) {
      for (const tx of committedTransactions) await tx.rollbackAll().catch(() => {});
      return glsResponse(res, { timestamp, signature, errorCode: GLS_ERROR.SUCCESS, Items: null });
    }

    return glsResponse(res, response);
  } catch (error) {
    if (error instanceof GlsError) throw error;
    console.error('[GLS betwin]', error);
    throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, errorMessage: 'Internal server error' });
  }
}

// ─── Refund ─────────────────────────────────────────────────────────
async function refund(req, res) {
  const { timestamp, signature, operatorId, allOrNone } = req.body;
  let items = req.body.Items || req.body.items || [];
  try {
    const response = { timestamp, signature, errorCode: GLS_ERROR.SUCCESS, Items: [] };
    const committedTransactions = [];

    for (const item of items) {
      const { txId, roundId, originalTxId, playerId, info, metadata, refundRound } = item;

      const ticket_id = `#GLS#${txId}`;
      const ticket_id_bet = `#GLS#${originalTxId}`;
      const round_id = `#GLS#${roundId ?? txId}`;
      const uuid = uuidv5(`${ticket_id}${round_id}`, process.env.ACCESS_KEY);

      const [countBet, countBet2, countPayout, countPayout2, countRollback] = await Promise.all([
        GetAsync(`statistics:#bet${ticket_id_bet}`),
        GetAsync(`statistics:#bet${round_id}`),
        GetAsync(`statistics:#result${ticket_id_bet}`),
        GetAsync(`statistics:#result${round_id}`),
        GetAsync(`statistics:#rollback${ticket_id}`)
      ]);

      const playerApi = playerId;
      const currency = req.body.currencyId;
      const pw = await findPlayerWallet(playerApi, currency);
      if (!pw) {
        response.Items.push({ externalTxId: txId, balance: Number(0).toFixed(4, Decimal.ROUND_DOWN), info, errorCode: GLS_ERROR.WRONG_PLAYER_ID, metadata });
        continue;
      }
      const balance = new Decimal(pw.wallet.balance);

      const recordProvider = await findProvider();
      if (!recordProvider) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.GENERAL_ERROR, metadata });
        continue;
      }

      const providerArgs = await getProviderArgs({ providerId: recordProvider.id, agentId: pw.wallet.agent_id, playerApi });
      const hash = computeSignature(timestamp, providerArgs.operatorId, providerArgs.secretKey);

      if (providerArgs.operatorId !== String(operatorId)) {
        response.errorCode = GLS_ERROR.WRONG_OPERATOR_ID;
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.WRONG_OPERATOR_ID, metadata });
        continue;
      }

      if (hash !== signature) {
        response.errorCode = GLS_ERROR.WRONG_CREDENTIALS;
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.WRONG_CREDENTIALS, metadata });
        continue;
      }

      if (countRollback) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.TX_ALREADY_EXISTS, metadata });
        continue;
      }

      if (originalTxId && (!countBet && !countPayout)) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.TX_NOT_FOUND, metadata });
        continue;
      }

      if (!refundRound && countBet && countPayout) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.TX_ALREADY_WON, metadata });
        continue;
      }

      const LogBet = countBet ? JSON.parse(countBet) : countPayout ? JSON.parse(countPayout) : null;
      const LogRoundBet = countBet2 ? JSON.parse(countBet2) : null;
      const LogRoundPayout = countPayout2 ? JSON.parse(countPayout2) : null;
      const gameId = LogBet?.game_id ?? LogRoundBet?.game_id ?? LogRoundPayout?.game_id;

      const recordGame = await findGame(gameId);
      if (!recordGame) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.GAME_NOT_FOUND, metadata });
        continue;
      }

      const recordAgent = await findAgent(pw.wallet.agent_id);

      setupContext(req, { player: pw.player, wallet: pw.wallet, agent: recordAgent, provider: recordProvider, game: recordGame });
      req.ticket_id = ticket_id;
      req.round_id = round_id;
      req.uuid = uuid;

      const itemResponses = [];

      if (refundRound) {
        // Refund bet from round (credit back to player)
        if (LogRoundBet) {
          const refundAmount = new Decimal(Math.abs(parseFloat(LogRoundBet.amount)));
          const tx = createTransaction(req);
          const recordWallet = await UpdateWallet({ req, amount: refundAmount, type: 'credit' });
          if (recordWallet) {
            tx.addWallet({ wallet: recordWallet, amount: refundAmount, type: 'credit' });
            const afterBal = new Decimal(recordWallet.balance);
            const beforeBal = afterBal.minus(refundAmount.abs());

            const redisKey = `statistics:#rollback#bet${round_id}`;
            const redisLog = CreateLogStatistic({ req, beforeBalance: beforeBal, afterBalance: afterBal, amount: refundAmount, type: 'rollback' });
            await SetAsync(redisKey, JSON.stringify(redisLog), 'EX', 6000);
            tx.addRedis(redisKey);

            const logGame = await Queue.logGame(CreateLogGames({ req, beforeBalance: beforeBal, afterBalance: afterBal, amount: refundAmount, type: 'rollback' }));
            if (logGame) tx.addLogGame(logGame);

            tx.commit();
            committedTransactions.push(tx);
            req.wallet = { ...req.wallet, balance: parseFloat(afterBal) };
            itemResponses.push({ externalTxId: txId, balance: Number(afterBal.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.SUCCESS, metadata });
          }
        }

        // Refund payout from round (debit back from player)
        if (LogRoundPayout) {
          const refundAmount = new Decimal(Math.abs(parseFloat(LogRoundPayout.amount)));
          const tx = createTransaction(req);
          const recordWallet = await UpdateWallet({ req, amount: refundAmount, type: 'debit' });
          if (recordWallet) {
            tx.addWallet({ wallet: recordWallet, amount: refundAmount, type: 'debit' });
            const afterBal = new Decimal(recordWallet.balance);
            const beforeBal = afterBal.plus(refundAmount.abs());

            const redisKey = `statistics:#rollback#payout${round_id}`;
            const redisLog = CreateLogStatistic({ req, beforeBalance: beforeBal, afterBalance: afterBal, amount: new Decimal(-refundAmount.abs()), type: 'rollback' });
            await SetAsync(redisKey, JSON.stringify(redisLog), 'EX', 6000);
            tx.addRedis(redisKey);

            const logGame = await Queue.logGame(CreateLogGames({ req, beforeBalance: beforeBal, afterBalance: afterBal, amount: new Decimal(-refundAmount.abs()), type: 'rollback' }));
            if (logGame) tx.addLogGame(logGame);

            tx.commit();
            committedTransactions.push(tx);
            req.wallet = { ...req.wallet, balance: parseFloat(afterBal) };
            itemResponses.push({ externalTxId: txId, balance: Number(afterBal.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.SUCCESS, metadata });
          }
        }
      } else {
        // Single tx refund
        if (!LogBet) {
          response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.TX_NOT_FOUND, metadata });
          continue;
        }

        const logType = LogBet.type;
        const refundAmount = new Decimal(Math.abs(parseFloat(LogBet.amount)));
        const walletType = logType === 'result' ? 'debit' : 'credit';

        const tx = createTransaction(req);
        const recordWallet = await UpdateWallet({ req, amount: refundAmount, type: walletType });
        if (!recordWallet) {
          response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.LOW_BALANCE, metadata });
          continue;
        }
        tx.addWallet({ wallet: recordWallet, amount: refundAmount, type: walletType });

        const afterBal = new Decimal(recordWallet.balance);
        const beforeBal = walletType === 'credit'
          ? afterBal.minus(refundAmount.abs())
          : afterBal.plus(refundAmount.abs());

        const rollbackAmount = logType === 'result' ? new Decimal(-refundAmount.abs()) : refundAmount;

        const redisKey = `statistics:#rollback${ticket_id}`;
        const redisLog = CreateLogStatistic({ req, beforeBalance: beforeBal, afterBalance: afterBal, amount: rollbackAmount, type: 'rollback' });
        await SetAsync(redisKey, JSON.stringify(redisLog), 'EX', 6000);
        tx.addRedis(redisKey);

        const logGame = await Queue.logGame(CreateLogGames({ req, beforeBalance: beforeBal, afterBalance: afterBal, amount: rollbackAmount, type: 'rollback' }));
        if (logGame) tx.addLogGame(logGame);

        tx.commit();
        committedTransactions.push(tx);
        req.wallet = { ...req.wallet, balance: parseFloat(afterBal) };
        itemResponses.push({ externalTxId: txId, balance: Number(afterBal.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.SUCCESS, metadata: '' });
      }

      response.Items.push(...itemResponses);
    }

    if (allOrNone && response.Items.some((i) => isNonDuplicateError(i.errorCode))) {
      for (const tx of committedTransactions) await tx.rollbackAll().catch(() => {});
      return glsResponse(res, { timestamp, signature, errorCode: GLS_ERROR.SUCCESS, Items: null });
    }

    return glsResponse(res, response);
  } catch (error) {
    if (error instanceof GlsError) throw error;
    console.error('[GLS refund]', error);
    throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, errorMessage: 'Internal server error' });
  }
}

// ─── Amend ──────────────────────────────────────────────────────────
async function amend(req, res) {
  const { timestamp, signature, operatorId } = req.body;
  let items = req.body.Items || req.body.items || [];
  try {
    const response = { timestamp, signature, errorCode: GLS_ERROR.SUCCESS, Items: [] };

    for (const item of items) {
      const { txId, roundId, info, metadata, playerId, winTxId, amendAmount, operationType, winOperationType, gameId } = item;

      const ticket_id = `#GLS#${txId}`;
      const ticket_id_bet = `#GLS#${winTxId}`;
      const round_id = `#GLS#${roundId}`;
      const uuid = uuidv5(`${ticket_id}${round_id}`, process.env.ACCESS_KEY);

      const [countPayout, countBet, countPayout2, count] = await Promise.all([
        GetAsync(`statistics:#result${ticket_id_bet}`),
        GetAsync(`statistics:#bet${ticket_id_bet}`),
        GetAsync(`statistics:#result${round_id}`),
        GetAsync(`statistics:#result${ticket_id}`)
      ]);

      const playerApi = playerId;
      const currency = req.body.currencyId;
      const pw = await findPlayerWallet(playerApi, currency);
      if (!pw) {
        response.Items.push({ externalTxId: txId, balance: Number(0).toFixed(4, Decimal.ROUND_DOWN), info, errorCode: GLS_ERROR.WRONG_PLAYER_ID, metadata });
        continue;
      }
      const balance = new Decimal(pw.wallet.balance);

      if (!AMEND_WIN_OPERATION_TYPES.includes(Number(winOperationType))) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.INCORRECT_OPERATION_TYPE, metadata });
        continue;
      }

      if (Number(winOperationType) === 1 && countBet) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.INVALID_DATA, metadata });
        continue;
      }

      if (Number(winOperationType) === 2 && (!countPayout || !countPayout2)) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.TX_NOT_FOUND, metadata });
        continue;
      }

      const recordProvider = await findProvider();
      if (!recordProvider) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.GENERAL_ERROR, metadata });
        continue;
      }

      const providerArgs = await getProviderArgs({ providerId: recordProvider.id, agentId: pw.wallet.agent_id, playerApi });
      const hash = computeSignature(timestamp, providerArgs.operatorId, providerArgs.secretKey);

      if (providerArgs.operatorId !== String(operatorId)) {
        response.errorCode = GLS_ERROR.WRONG_OPERATOR_ID;
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.WRONG_OPERATOR_ID, metadata });
        continue;
      }

      if (hash !== signature) {
        response.errorCode = GLS_ERROR.WRONG_CREDENTIALS;
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.WRONG_CREDENTIALS, metadata });
        continue;
      }

      const recordAgent = await findAgent(pw.wallet.agent_id);
      const recordGame = await findGame(gameId);
      if (!recordGame) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.GAME_NOT_FOUND, metadata });
        continue;
      }

      const amount = new Decimal(amendAmount);
      const walletType = Number(operationType) === 37 ? 'debit' : 'credit';

      if (Number(operationType) === 37 && amount.greaterThan(balance)) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.LOW_BALANCE, metadata });
        continue;
      }

      setupContext(req, { player: pw.player, wallet: pw.wallet, agent: recordAgent, provider: recordProvider, game: recordGame });
      req.ticket_id = ticket_id;
      req.round_id = round_id;
      req.uuid = uuid;

      const tx = createTransaction(req);
      const recordWallet = await UpdateWallet({ req, amount, type: walletType });
      if (!recordWallet) {
        response.Items.push({ externalTxId: txId, balance: Number(balance.toFixed(4, Decimal.ROUND_DOWN)), info, errorCode: GLS_ERROR.LOW_BALANCE, metadata });
        continue;
      }
      tx.addWallet({ wallet: recordWallet, amount, type: walletType });

      const afterBalance = new Decimal(recordWallet.balance);
      const beforeBalance = walletType === 'debit'
        ? afterBalance.plus(amount.abs())
        : afterBalance.minus(amount.abs());

      const amendLogAmount = walletType === 'debit' ? new Decimal(-amount.abs()) : amount.abs();

      const redisKey = `statistics:#rollback${ticket_id}`;
      const redisLog = CreateLogStatistic({ req, beforeBalance, afterBalance, amount: amendLogAmount, type: 'rollback' });
      await SetAsync(redisKey, JSON.stringify(redisLog), 'EX', 6000);
      tx.addRedis(redisKey);

      const logGame = await Queue.logGame(CreateLogGames({ req, beforeBalance, afterBalance, amount: amendLogAmount, type: 'rollback' }));
      if (logGame) tx.addLogGame(logGame);

      tx.commit();
      req.wallet = { ...req.wallet, balance: parseFloat(afterBalance) };

      response.Items.push({
        externalTxId: txId,
        balance: Number(afterBalance.toFixed(4, Decimal.ROUND_DOWN)),
        info,
        errorCode: GLS_ERROR.SUCCESS,
        metadata: ''
      });
    }

    return glsResponse(res, response);
  } catch (error) {
    if (error instanceof GlsError) throw error;
    console.error('[GLS amend]', error);
    throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, errorMessage: 'Internal server error' });
  }
}

// ─── Charge ─────────────────────────────────────────────────────────
async function charge(req, res) {
  const { timestamp, signature, metadata, txId, playerId, chargeAmount, gameId, operatorId, token, currencyId, operationType, changeBalance } = req.body;
  try {
    const base = { timestamp, signature, externalTxId: txId, metadata };
    const fail = (errorCode, balance) => { throw new GlsError(errorCode, { ...base, balance }); };

    const recordSession = await findSession(token);
    const playerApi = recordSession?.player_api || playerId;
    const currency = recordSession?.currency_from || currencyId;

    const ticket_id = `#GLS#${txId}`;
    const round_id = `#GLS#${txId}`;
    const uuid = uuidv5(`${ticket_id}${round_id}`, process.env.ACCESS_KEY);
    const count = await GetAsync(`statistics:#rollback${ticket_id}`);

    const pw = await findPlayerWallet(playerApi, currency);
    if (!pw) fail(GLS_ERROR.WRONG_PLAYER_ID, Number(0).toFixed(4, Decimal.ROUND_DOWN));
    const balance = new Decimal(pw.wallet.balance);
    const bal = Number(balance.toFixed(4, Decimal.ROUND_DOWN));

    if (!CHARGE_OPERATION_TYPES.includes(Number(operationType)) && changeBalance) fail(GLS_ERROR.INCORRECT_OPERATION_TYPE, bal);
    if (count) fail(GLS_ERROR.TX_ALREADY_EXISTS, bal);
    if (currencyId && pw.wallet.currency?.toUpperCase() !== currencyId?.toUpperCase()) fail(GLS_ERROR.WRONG_CURRENCY_ID, bal);
    if (!recordSession) fail(GLS_ERROR.SESSION_NOT_FOUND, bal);

    const obj = await JsonWebToken.verifyByOnly({ sid: recordSession.s_id, key: 'gls' });
    if (!obj) fail(GLS_ERROR.SESSION_EXPIRED, bal);

    const recordProvider = await findProvider();
    if (!recordProvider) fail(GLS_ERROR.GENERAL_ERROR, bal);

    const recordAgent = await findAgent(pw.wallet.agent_id);
    const recordGame = await findGame(gameId);
    if (!recordGame) fail(GLS_ERROR.GAME_NOT_FOUND, bal);

    const providerArgs = await getProviderArgs({ providerId: recordProvider.id, agentId: pw.wallet.agent_id, playerApi });
    const hash = computeSignature(timestamp, providerArgs.operatorId, providerArgs.secretKey);

    if (providerArgs.operatorId !== String(operatorId)) fail(GLS_ERROR.WRONG_OPERATOR_ID, bal);
    if (hash !== signature) fail(GLS_ERROR.WRONG_CREDENTIALS, bal);

    const amount = new Decimal(changeBalance ? chargeAmount : 0);
    if (amount.greaterThan(balance)) fail(GLS_ERROR.LOW_BALANCE, bal);

    setupContext(req, { session: recordSession, player: pw.player, wallet: pw.wallet, agent: recordAgent, provider: recordProvider, game: recordGame });
    req.ticket_id = ticket_id;
    req.round_id = round_id;
    req.uuid = uuid;

    const tx = createTransaction(req);
    const recordWallet = await UpdateWallet({ req, amount, type: 'debit' });
    if (!recordWallet) fail(GLS_ERROR.LOW_BALANCE, bal);
    tx.addWallet({ wallet: recordWallet, amount, type: 'debit' });

    const afterBalance = new Decimal(recordWallet.balance);
    const beforeBalance = afterBalance.plus(amount.abs());

    const redisKey = `statistics:#rollback${ticket_id}`;
    const redisLog = CreateLogStatistic({ req, beforeBalance, afterBalance, amount: new Decimal(-amount.abs()), type: 'rollback' });
    await SetAsync(redisKey, JSON.stringify(redisLog), 'EX', 6000);
    tx.addRedis(redisKey);

    const logGame = await Queue.logGame(CreateLogGames({ req, beforeBalance, afterBalance, amount: new Decimal(-amount.abs()), type: 'rollback' }));
    if (logGame) tx.addLogGame(logGame);

    tx.commit();

    return glsResponse(res, { ...base, errorCode: GLS_ERROR.SUCCESS, balance: Number(afterBalance.toFixed(4, Decimal.ROUND_DOWN)) });
  } catch (error) {
    if (error instanceof GlsError) throw error;
    console.error('[GLS charge]', error);
    throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, externalTxId: txId, balance: Number(0).toFixed(4, Decimal.ROUND_DOWN), metadata });
  }
}

// ─── PromoWin ───────────────────────────────────────────────────────
async function promowin(req, res) {
  const { timestamp, signature, operatorId, currencyId, operationType } = req.body;
  const { playerId, promoWinAmount, txId, gameId } = req.body;
  try {
    const base = { timestamp, signature, externalTxId: txId, currencyId, bonusBalance: 0, info: '', metadata: req.body.metadata };
    const fail = (errorCode, balance) => { throw new GlsError(errorCode, { ...base, balance }); };

    const playerApi = playerId;
    const currency = currencyId;
    const pw = await findPlayerWallet(playerApi, currency);
    if (!pw) fail(GLS_ERROR.WRONG_PLAYER_ID, Number(0).toFixed(4, Decimal.ROUND_DOWN));
    const balance = new Decimal(pw.wallet.balance);
    const bal = Number(balance.toFixed(4, Decimal.ROUND_DOWN));

    if (!PROMO_WIN_OPERATION_TYPES.includes(Number(operationType))) fail(GLS_ERROR.INCORRECT_OPERATION_TYPE, bal);

    const ticket_id = `#GLS#${txId}`;
    const round_id = `#GLS#${txId}`;
    const uuid = uuidv5(`${ticket_id}${round_id}`, process.env.ACCESS_KEY);
    const count = await GetAsync(`statistics:#rollback${ticket_id}`);

    if (count) fail(GLS_ERROR.TX_ALREADY_EXISTS, bal);
    if (currencyId && pw.wallet.currency?.toUpperCase() !== currencyId?.toUpperCase()) fail(GLS_ERROR.WRONG_CURRENCY_ID, bal);

    if (!gameId) return glsResponse(res, { ...base, errorCode: GLS_ERROR.SUCCESS, balance: bal });

    const recordProvider = await findProvider();
    const recordGame = await findGame(gameId);
    if (!recordGame) return glsResponse(res, { ...base, errorCode: GLS_ERROR.SUCCESS, balance: bal });

    const recordAgent = await findAgent(pw.wallet.agent_id);

    const providerArgs = await getProviderArgs({ providerId: recordProvider?.id, agentId: pw.wallet.agent_id, playerApi });
    const hash = computeSignature(timestamp, providerArgs.operatorId, providerArgs.secretKey);

    if (providerArgs.operatorId !== String(operatorId)) fail(GLS_ERROR.WRONG_OPERATOR_ID, bal);
    if (hash !== signature) fail(GLS_ERROR.WRONG_CREDENTIALS, bal);

    setupContext(req, { player: pw.player, wallet: pw.wallet, agent: recordAgent, provider: recordProvider, game: recordGame });
    req.ticket_id = ticket_id;
    req.round_id = round_id;
    req.uuid = uuid;

    const tx = createTransaction(req);
    const amount = new Decimal(promoWinAmount);

    const recordWallet = await UpdateWallet({ req, amount, type: 'credit' });
    if (!recordWallet) fail(GLS_ERROR.LOW_BALANCE, bal);
    tx.addWallet({ wallet: recordWallet, amount, type: 'credit' });

    const afterBalance = new Decimal(recordWallet.balance);
    const beforeBalance = afterBalance.minus(amount.abs());

    const redisKey = `statistics:#rollback${ticket_id}`;
    const redisLog = CreateLogStatistic({ req, beforeBalance, afterBalance, amount, type: 'rollback' });
    await SetAsync(redisKey, JSON.stringify(redisLog), 'EX', 6000);
    tx.addRedis(redisKey);

    const logGame = await Queue.logGame(CreateLogGames({ req, beforeBalance, afterBalance, amount, type: 'rollback' }));
    if (logGame) tx.addLogGame(logGame);

    tx.commit();

    return glsResponse(res, { ...base, errorCode: GLS_ERROR.SUCCESS, balance: Number(afterBalance.toFixed(4, Decimal.ROUND_DOWN)) });
  } catch (error) {
    if (error instanceof GlsError) throw error;
    console.error('[GLS promowin]', error);
    throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, externalTxId: txId, currencyId, balance: 0, bonusBalance: 0, info: '', metadata: req.body.metadata });
  }
}

// ─── RefreshToken ───────────────────────────────────────────────────
async function refreshtoken(req, res) {
  const { changeToken, token, tokenLifeTime, timestamp, operatorId, signature } = req.body;
  try {
    const recordSession = await findSession(token);
    if (!recordSession) throw new GlsError(GLS_ERROR.SESSION_NOT_FOUND, { timestamp, signature, token });

    const providerArgs = await getProviderArgs({ providerId: recordSession.provider_id, agentId: recordSession.agent_id, playerApi: recordSession.player_api });
    const hash = computeSignature(timestamp, providerArgs.operatorId, providerArgs.secretKey);

    if (providerArgs.operatorId !== String(operatorId)) throw new GlsError(GLS_ERROR.WRONG_OPERATOR_ID, { timestamp, signature, token });
    if (hash !== signature) throw new GlsError(GLS_ERROR.WRONG_CREDENTIALS, { timestamp, signature, token });

    const obj = await JsonWebToken.verifyByOnly({ sid: recordSession.s_id, key: 'gls' });
    if (!obj) throw new GlsError(GLS_ERROR.SESSION_EXPIRED, { timestamp, signature, token });

    let currentSession = recordSession;

    if (changeToken) {
      const { sessionId } = process.env.NODE_ENV === 'production'
        ? await JsonWebToken.signOnly({ _id: recordSession.player_id, playerApiUsername: recordSession.player_api }, { key: 'gls' })
        : await JsonWebToken.signOnlyPlatform({ _id: recordSession.player_id, playerApiUsername: recordSession.player_api }, { key: 'gls' });

      const newSession = await updateSession({ playerApi: recordSession.player_api, newSId: sessionId });
      if (newSession) currentSession = newSession;
    } else if (tokenLifeTime == 0) {
      await JsonWebToken.destroyByOnly(recordSession.player_id ?? obj._id);
    } else if (tokenLifeTime > 0) {
      const expiresIn = Number(tokenLifeTime);
      const { sessionId } = process.env.NODE_ENV === 'production'
        ? await JsonWebToken.signOnly({ _id: recordSession.player_id, playerApiUsername: recordSession.player_api }, { key: 'gls', expiresIn: `${expiresIn}s` })
        : await JsonWebToken.signOnlyPlatform({ _id: recordSession.player_id, playerApiUsername: recordSession.player_api }, { key: 'gls', expiresIn: `${expiresIn}s` });

      const newSession = await updateSession({ playerApi: recordSession.player_api, newSId: sessionId });
      if (newSession) currentSession = newSession;
    }

    return glsResponse(res, { timestamp, signature, token: currentSession.s_id, errorCode: GLS_ERROR.SUCCESS });
  } catch (error) {
    if (error instanceof GlsError) throw error;
    console.error('[GLS refreshtoken]', error);
    throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, token });
  }
}

// ─── CheckTxStatus ──────────────────────────────────────────────────
async function checktxstatus(req, res) {
  const { timestamp, signature, externalTxId, providerTxId, operatorId } = req.body;
  try {
    const txSearch = externalTxId || providerTxId;
    if (!txSearch) throw new GlsError(GLS_ERROR.PARAM_MISSING, { timestamp, signature, errorMessage: 'Missing externalTxId or providerTxId' });

    const betKey = `statistics:#bet${txSearch}`;
    const resultKey = `statistics:#result${txSearch}`;
    const rollbackKey = `statistics:#rollback${txSearch}`;

    const [betRecord, resultRecord, rollbackRecord] = await Promise.all([
      GetAsync(betKey),
      GetAsync(resultKey),
      GetAsync(rollbackKey)
    ]);

    const record = resultRecord || betRecord || rollbackRecord;
    if (!record) throw new GlsError(GLS_ERROR.TX_NOT_FOUND, { timestamp, signature, errorMessage: 'Transaction Not Found' });

    const parsed = JSON.parse(record);

    const playerApi = parsed.player_api;
    if (playerApi) {
      const pw = await findPlayerWallet(playerApi, parsed.currency);
      if (pw) {
        const recordProvider = await findProvider();
        if (recordProvider) {
          const providerArgs = await getProviderArgs({ providerId: recordProvider.id, agentId: pw.wallet.agent_id, playerApi });
          const hash = computeSignature(timestamp, providerArgs.operatorId, providerArgs.secretKey);
          if (providerArgs.operatorId !== String(operatorId)) throw new GlsError(GLS_ERROR.WRONG_OPERATOR_ID, { timestamp, signature, errorMessage: 'Wrong Operator Id' });
          if (hash !== signature) throw new GlsError(GLS_ERROR.WRONG_CREDENTIALS, { timestamp, signature, errorMessage: 'Wrong API Credentials' });
        }
      }
    }

    const logType = resultRecord ? 'result' : betRecord ? 'bet' : 'rollback';
    const opTypeMap = { bet: 1, result: 2, rollback: 0 };

    return glsResponse(res, {
      timestamp,
      signature,
      errorCode: GLS_ERROR.SUCCESS,
      txStatus: true,
      operationType: parsed.operation_type ?? opTypeMap[logType] ?? 1,
      txCreationDate: parsed.created_at || parsed.timestamp || '',
      externalTxId: txSearch,
      balanceBefore: parsed.before_balance,
      balanceAfter: parsed.after_balance,
      currencyId: parsed.currency || '',
      amount: parsed.amount
    });
  } catch (error) {
    if (error instanceof GlsError) throw error;
    console.error('[GLS checktxstatus]', error);
    throw new GlsError(GLS_ERROR.GENERAL_ERROR, { timestamp, signature, errorMessage: 'Internal server error' });
  }
}
