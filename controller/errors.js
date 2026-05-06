/**
 * Galaxsys (RGS) error codes — per API v4.1
 */

export const GLS_ERROR = {
  SUCCESS: 1,
  SESSION_NOT_FOUND: 2,
  SESSION_EXPIRED: 3,
  WRONG_PLAYER_ID: 4,
  PLAYER_BLOCKED: 5,
  LOW_BALANCE: 6,
  TX_NOT_FOUND: 7,
  TX_ALREADY_EXISTS: 8,
  GAME_NOT_FOUND: 11,
  WRONG_CREDENTIALS: 12,
  TX_ALREADY_ROLLED_BACK: 14,
  WRONG_OPERATOR_ID: 15,
  WRONG_CURRENCY_ID: 16,
  PARAM_MISSING: 17,
  INVALID_DATA: 18,
  INCORRECT_OPERATION_TYPE: 19,
  TX_ALREADY_WON: 20,
  WRONG_TIME_FORMAT: 21,
  SINGLE_BET_LIMIT_EXCEEDED: 22,
  GENERAL_ERROR: 999
};

export class GlsError extends Error {
  constructor(errorCode, data = {}) {
    super(data.errorMessage || `GLS Error ${errorCode}`);
    this.name = 'GlsError';
    this.errorCode = errorCode;
    this.responseData = { ...data, errorCode };
  }
}

export const glsResponse = (res, data) => res.status(200).json(data);
