import './utilis/init-listeners.js';
import 'dotenv/config';
import express from 'express';
import bodyParser from 'body-parser';
import cors from 'cors';
import { errorHandler } from './middleware/error-handler.js';
import { index } from './controller/app.controller.js';
import { run as redis } from './utilis/db/redis/redis.enterprise.js';
import { register } from './monitor/metrics.js';
import { requestLoggerMiddleware } from './middleware/request-logger.js';

if (!process.env.NODE_ENV) {
  throw 'npm run dev : development or npm run start : production';
}
console.log(process.env.NODE_ENV);

const app = express();

app.use((req, res, next) => {
  delete req.headers['content-encoding'];
  next();
});

app.use(bodyParser.json({ limit: '50mb', extended: true }));
app.use(bodyParser.urlencoded({ limit: '50mb', extended: true }));

const port = process.env.PORT || 3000;

app.use(cors());
app.use(requestLoggerMiddleware);

// Prometheus metrics endpoint
app.get('/metrics', async (req, res, next) => {
  try {
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
  } catch (err) {
    next(err);
  }
});

app.get('/', (req, res) => {
  res.status(200).json({
    service: 'Galaxsys Platform API',
    status: 'running',
    environment: process.env.NODE_ENV,
    timestamp: new Date().toISOString()
  });
});

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok', timestamp: Date.now() });
});

// ─── Galaxsys API Routes (no shared middleware - each method validates itself) ─
app.post('/authenticate', index);
app.post('/getbalance', index);
app.post('/bet', index);
app.post('/win', index);
app.post('/betwin', index);
app.post('/refund', index);
app.post('/amend', index);
app.post('/charge', index);
app.post('/promowin', index);
app.post('/CheckTxStatus', index);
app.post('/RefreshToken', index);

// 404 Handler
app.use((req, res) => {
  res.status(404).json({ errorCode: 999, errorMessage: 'Not Found' });
});

// Global Error Handler
app.use(errorHandler);

const run = async () => {
  app.listen(port, () => {
    console.log(`Listening on http://localhost:${port}`);
  });
  redis().catch((err) => {
    console.log('Redis client Error', err);
    process.exit(1);
  });
};

run().catch((err) => {
  console.log('error', err);
});
