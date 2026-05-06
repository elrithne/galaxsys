import { GlsError } from '../controller/errors.js';

export const getErrorMessage = (error) => {
  if (error instanceof Error) {
    return error.message;
  }
  if (error && typeof error === 'object' && 'message' in error) {
    return String(error.message);
  }
  if (typeof error === 'string') {
    return error;
  }
  return 'An error occurred';
};

export class CustomError extends Error {
  constructor({ message, messageCode = '11108', code = 500, success = false }) {
    super(message);
    this.messageCode = messageCode;
    this.code = code;
    this.success = success;
    Error.captureStackTrace(this, this.constructor);
  }
}

export const errorHandler = (error, req, res, next) => {
  if (error instanceof GlsError) {
    return res.status(200).json(error.responseData);
  }

  if (error instanceof CustomError) {
    return res.status(error.code).json({
      code: parseInt(error.messageCode),
      message: error.message
    });
  }

  // For pino response logger error
  req.error = error;

  // Handle unexpected errors
  res.status(500).json({
    code: 11108,
    message: 'Internal server error'
  });
};
