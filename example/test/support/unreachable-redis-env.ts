// Imported before AppModule, which reads REDIS_URL when it is loaded. Port 1
// on loopback refuses every connection at once.
process.env.REDIS_URL = 'redis://127.0.0.1:1';
