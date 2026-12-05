const { createMockBroker } = require('./app');
const port = Number(process.env.PORT || 3100);
createMockBroker().listen(port, '0.0.0.0', () => console.log(`mock-broker is listening on port ${port}`));
