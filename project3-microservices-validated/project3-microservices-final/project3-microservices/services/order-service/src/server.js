const { createOrderService } = require('./app');
const port = Number(process.env.PORT || 3003);
const server = createOrderService();
server.listen(port, '0.0.0.0', () => {
  console.log(`order-service is listening on port ${port}`);
  server.startWorkers();
});
