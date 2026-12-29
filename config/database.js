const mongoose = require('mongoose');

const connectDatabase = () => {
    mongoose.connect(process.env.MONGO_DB_URI.replace('/bypass_db', '/website_db'));
};

module.exports = { connectDatabase };