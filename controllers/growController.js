const { MongoClient } = require('mongodb');

let sharedClient = null;
let sharedClientPromise = null;

async function getSharedClient() {
    if (sharedClient) return sharedClient;
    if (sharedClientPromise) return sharedClientPromise;

    const uri = process.env.MONGO_DB_URI;
    if (!uri) {
        throw new Error('MONGO_DB_URI is not set');
    }

    const client = new MongoClient(uri);
    sharedClientPromise = client.connect().then(() => {
        sharedClient = client;
        return sharedClient;
    }).catch((err) => {
        sharedClientPromise = null;
        throw err;
    });

    return sharedClientPromise;
}

function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const getGrowRedirectPage = (req, res) => {
    const { renderGrowRedirectPage } = require('../views/growRedirect');
    res.send(renderGrowRedirectPage());
};

const handleGrowLogin = async (req, res) => {
    try {
        const { email } = req.body || {};

        if (typeof email !== 'string' || !email.trim()) {
            return res.status(400).json({ error: 'Email is required' });
        }

        const emailLower = email.toLowerCase().trim();

        // Strict Gmail format check (blocks regex injection / malformed payloads)
        if (!/^[a-z0-9._%+-]+@gmail\.com$/i.test(emailLower)) {
            return res.status(400).json({ error: 'Please use a valid Gmail address' });
        }

        try {
            const dbName = process.env.DB || 'bypass_db';
            const collectionName = process.env.COLLECTION || 'accounts';

            const client = await getSharedClient();
            const collection = client.db(dbName).collection(collectionName);

            // Try exact match first (uses index)
            let account = await collection.findOne({ email: emailLower });

            // Safe escaped case-insensitive fallback
            if (!account) {
                account = await collection.findOne({
                    email: { $regex: `^${escapeRegex(emailLower)}$`, $options: 'i' }
                });
            }

            if (!account) {
                return res.status(404).json({ error: 'Email not found in database' });
            }

            if (!account.refresh_link) {
                return res.status(404).json({ error: 'No refresh link available for this email' });
            }

            const refreshLink = String(account.refresh_link);
            let infoValue = '';
            const infoMatch = refreshLink.match(/info=([^&]*)/);
            if (infoMatch) {
                infoValue = infoMatch[1];
            }

            const transformedLink = `grow://{url}/google/mobile/callback?info=${infoValue}`;

            return res.json({
                success: true,
                email: emailLower,
                redirectUrl: transformedLink
            });
        } catch (dbError) {
            console.error('[Grow Login] Database error:', dbError.message);
            return res.status(500).json({ error: 'Database connection error' });
        }
    } catch (error) {
        console.error('[Grow Login] Error:', error.message);
        res.status(500).json({ error: 'An error occurred processing your request' });
    }
};

module.exports = {
    getGrowRedirectPage,
    handleGrowLogin
};
