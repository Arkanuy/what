const bcrypt = require('bcrypt');
const User = require('../models/User');
const { renderLoginPage } = require('../views/login'); // Sesuaikan path

const DEFAULT_ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'adminadmin';
const DEFAULT_ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'adminmin123';

const createDefaultAdmin = async () => {
    try {
        const existing = await User.findOne({ username: DEFAULT_ADMIN_USERNAME });
        if (existing) {
            console.log('[Auth] ✅ Admin already exists, skipping');
            return;
        }
        const hashedPassword = await bcrypt.hash(DEFAULT_ADMIN_PASSWORD, 10);
        const result = await User.create({
            username: DEFAULT_ADMIN_USERNAME,
            password: hashedPassword,
            role: 'admin'
        });
        console.log('[Auth] ✅ Admin configured:', result.username);
    } catch (error) {
        console.error('[Auth] ❌ Error configuring admin:', error.message);
    }
};

const login = async (req, res) => {
    try {
        const { username, password } = req.body || {};

        if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
            console.log('[Auth] ❌ Missing or invalid credentials');
            return res.send(renderLoginPage('Username and password are required'));
        }

        const cleanUsername = username.trim();
        console.log('[Auth] Login attempt:', cleanUsername);

        const user = await User.findOne({ username: cleanUsername });

        if (!user) {
            console.log('[Auth] ❌ User not found:', cleanUsername);
            return res.send(renderLoginPage('Username or password is incorrect'));
        }

        console.log('[Auth] ✓ User found:', cleanUsername, 'Role:', user.role);
        const isPasswordValid = await bcrypt.compare(password, user.password);

        if (!isPasswordValid) {
            console.log('[Auth] ❌ Password invalid for:', cleanUsername);
            return res.send(renderLoginPage('Username or password is incorrect'));
        }

        console.log('[Auth] ✓ Password valid for:', cleanUsername);
        req.session.userId = user._id;
        req.session.username = user.username;
        req.session.role = user.role;

        req.session.save((err) => {
            if (err) {
                console.error('[Auth] Session save error:', err);
                return res.send(renderLoginPage('An error occurred. Please try again'));
            }
            
            if (user.role === 'admin') {
                console.log('[Auth] ✅ Admin login successful');
                return res.redirect('/admin');
            } else {
                console.log('[Auth] ✅ User login successful');
                return res.redirect('/user');
            }
        });

    } catch (error) {
        console.error('[Auth] ❌ Login error:', error.message);
        res.send(renderLoginPage('An error occurred. Please try again'));
    }
};

const logout = (req, res) => {
    req.session.destroy();
    res.redirect('/login');
};

// Render login page endpoint
const getLoginPage = (req, res) => {
    const error = req.query.error || null;
    res.send(renderLoginPage(error));
};

module.exports = { createDefaultAdmin, login, logout, getLoginPage };