const { createApiGateway } = require('./app');
const port = Number(process.env.PORT || 8080);
createApiGateway().listen(port, '0.0.0.0', () => console.log(`api-gateway is listening on port ${port}`));
