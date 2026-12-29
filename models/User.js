const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
    username: { type: String, unique: true, required: true },
    password: { type: String, required: true },
    role: { type: String, enum: ['admin', 'user'], default: 'user' },
    createdBy: { type: String },
    createdAt: { type: Date, default: Date.now },
    customSettings: {
        enabled: { type: Boolean, default: false },
        changePassword: { type: Boolean, default: true },
        newPassword: { type: String, default: '' }
    },
    // Download permission: only users with canDownloadSuccess = true can download success files
    canDownloadSuccess: { type: Boolean, default: false },
    // Cumulative success mail count (incremented each time an account is successfully processed)
    successMailCount: { type: Number, default: 0 },
    // Current counters for password change outcome (resettable from admin)
    changedPassCount: { type: Number, default: 0 },
    unchangedPassCount: { type: Number, default: 0 }
});

module.exports = mongoose.model('User', userSchema);