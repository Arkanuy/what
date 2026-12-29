const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { renderLoginPage } = require('../views/login');

router.get('/login', (req, res) => {
    res.send(renderLoginPage());
});

router.post('/login', authController.login);

router.get('/logout', authController.logout);

router.get('/', (req, res) => {
    if (req.session.userId) {
        if (req.session.role === 'admin') {
            return res.redirect('/admin');
        } else {
            return res.redirect('/user');
        }
    }
    res.redirect('/login');
});

module.exports = router;