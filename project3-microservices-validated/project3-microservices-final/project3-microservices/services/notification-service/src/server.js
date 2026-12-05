const { createNotificationService } = require('./app');
const port = Number(process.env.PORT || 3005);
const server = createNotificationService();
server.listen(port, '0.0.0.0', () => {
  console.log(`notification-service is listening on port ${port}`);
  server.startWorkers();
});
