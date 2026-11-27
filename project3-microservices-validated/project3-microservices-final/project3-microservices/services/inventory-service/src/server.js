const { createInventoryService } = require('./app');

const port = Number(process.env.PORT || 3002);
const server = createInventoryService();
server.listen(port, '0.0.0.0', () => {
  console.log(`inventory-service is listening on port ${port}`);
});
