const path = require('path');

exports.getScreeningPage = (req, res) => {
  res.sendFile(path.join(__dirname, '../views/screening.html'));
};

exports.getAllProcessScreening = (req, res) => {
  res.sendFile(path.join(__dirname, '../views/screening.html'));
};

exports.getProcessScreening = (req, res) => {
  res.sendFile(path.join(__dirname, '../views/screening.html'));
};

exports.handleScreeningConnection = (io, globalQueueManager) => {
  io.on('connection', (socket) => {
    console.log('Admin connected to screening:', socket.id);

    // Send initial processor status
    const processors = globalQueueManager.getAllProcessorStatus();
    socket.emit('processors-status', processors);

    // Listen for screenshot request
    socket.on('request-screenshot', async ({ processorId }) => {
      try {
        const screenshot = await globalQueueManager.getProcessorScreenshot(processorId);
        socket.emit('screenshot-update', { processorId, screenshot });
      } catch (error) {
        socket.emit('screenshot-error', { processorId, error: error.message });
      }
    });

    socket.on('disconnect', () => {
      console.log('Admin disconnected from screening:', socket.id);
    });
  });
};

exports.streamProcessorStatus = (io, processorId, status, screenshot = null) => {
  io.emit('processor-update', {
    processorId,
    status,
    screenshot,
    timestamp: new Date()
  });
};

exports.streamProcessorError = (io, processorId, error, errorType) => {
  io.emit('processor-error', {
    processorId,
    error,
    errorType,
    timestamp: new Date()
  });
};

exports.streamProcessorLog = (io, processorId, message, type) => {
  io.emit('processor-log', {
    processorId,
    message,
    type,
    timestamp: new Date()
  });
};