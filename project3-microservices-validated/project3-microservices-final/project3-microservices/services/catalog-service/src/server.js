const { createCatalogService } = require('./app');

const port = Number(process.env.PORT || 3001);
const server = createCatalogService();
server.listen(port, '0.0.0.0', () => {
  console.log(`catalog-service is listening on port ${port}`);
});
