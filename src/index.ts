import { createServer } from './server.js';

const PORT = Number(process.env.PORT ?? 3000);

createServer().listen(PORT, () => {
  console.log(`BookingService listening on http://localhost:${PORT}`);
  console.log(`Inngest endpoint:        http://localhost:${PORT}/api/inngest`);
});
