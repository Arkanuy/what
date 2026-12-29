const mongoose = require('mongoose');

const successBatchSchema = new mongoose.Schema({
    batchId: { type: String, unique: true, required: true },
    createdAt: { type: Date, default: Date.now },
    processIds: [String],
    totalSuccess: { type: Number, default: 0 },
    emails: [String],
    downloaded: { type: Boolean, default: false },
    batchType: { type: String, enum: ['password_changed', 'password_unchanged'], required: true },
    
    // Separate tracking for accounts with/without backup codes
    emailsWithBackupCode: [String],
    emailsWithoutBackupCode: [String],
    
    // Per-user success tracking for admin view
    userSuccessMap: { type: Map, of: [String] } // userId -> [emails]
});

module.exports = mongoose.model('SuccessBatch', successBatchSchema);