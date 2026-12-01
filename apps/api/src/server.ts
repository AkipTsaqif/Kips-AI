import { createApp } from './app.js';

const app = createApp();
await app.listen({ host: '127.0.0.1', port: 3000 });
