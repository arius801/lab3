const { createPaymentService } = require('./app');
const port = Number(process.env.PORT || 3004);
const server = createPaymentService();
server.listen(port, '0.0.0.0', () => {
  console.log(`payment-service is listening on port ${port}`);
  server.startWorkers();
});
