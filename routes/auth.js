require('dotenv').config();

const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { Resend } = require('resend');

const router = express.Router();
const db = require('../db');

const resend = new Resend(process.env.RESEND_API_KEY);

const generateVerificationCode = () =>
  Math.floor(100000 + Math.random() * 900000).toString();

const generateToken = (user) => {
  return jwt.sign(
    { id: user.id, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
};

// POST /api/auth/register
router.post('/register', (req, res) => {
  const { username, email, password, role } = req.body;

  if (!username || !email || !password || !role) {
    return res.status(400).send({
      success: false,
      message: 'Please fill in all fields.'
    });
  }

  if (!['user', 'agent'].includes(role)) {
    return res.status(400).send({
      success: false,
      message: 'Invalid account type.'
    });
  }

  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) {
    console.error('Resend environment variables are missing.');
    return res.status(500).send({
      success: false,
      message: 'Email service is not configured.'
    });
  }

  const hashedPassword = bcrypt.hashSync(password, 8);

  const query = role === 'user'
    ? 'INSERT INTO users (username, email, password, role, verified) VALUES (?, ?, ?, ?, ?)'
    : 'INSERT INTO agents (name, email, password, role, verified) VALUES (?, ?, ?, ?, ?)';

  db.query(query, [username, email, hashedPassword, role, false], (err, results) => {
    if (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        return res.status(400).send({
          success: false,
          message: 'Email already exists.'
        });
      }

      console.error('Registration database error:', err);
      return res.status(500).send({
        success: false,
        message: 'Database error during registration.'
      });
    }

    const verificationCode = generateVerificationCode();

    const insertCodeQuery = `
      INSERT INTO email_verifications (email, verification_code)
      VALUES (?, ?)
      ON DUPLICATE KEY UPDATE verification_code = ?
    `;

    db.query(
      insertCodeQuery,
      [email, verificationCode, verificationCode],
      async (err) => {
        if (err) {
          console.error('Verification code database error:', err);
          return res.status(500).send({
            success: false,
            message: 'Could not generate verification code.'
          });
        }

        try {
          const { data, error } = await resend.emails.send({
            from: process.env.EMAIL_FROM,
            to: email,
            subject: 'Renty Email Verification',
            text: `Your Renty verification code is ${verificationCode}`,
            html: `
              <div style="font-family: Arial, sans-serif;">
                <h2>Welcome to Renty!</h2>
                <p>Your email verification code is:</p>
                <h1 style="letter-spacing: 5px;">${verificationCode}</h1>
                <p>Enter this code in Renty to verify your account.</p>
              </div>
            `
          });

          if (error) {
            console.error('RESEND EMAIL ERROR:', error);
            return res.status(500).send({
              success: false,
              message: 'Failed to send verification email.'
            });
          }

          console.log('Verification email sent:', data?.id);

          return res.status(201).send({
            success: true,
            message: `${role} registered successfully. Verification code sent to ${email}.`
          });

        } catch (error) {
          console.error('RESEND EMAIL ERROR:', error);
          return res.status(500).send({
            success: false,
            message: 'Failed to send verification email.'
          });
        }
      }
    );
  });
});

// POST /api/auth/login
router.post('/login', (req, res) => {
  const { email, password, role } = req.body;

  if (!email || !password || !role) {
    return res.status(400).send({
      success: false,
      message: 'Please provide email, password and account type.'
    });
  }

  if (!['user', 'agent'].includes(role)) {
    return res.status(400).send({
      success: false,
      message: 'Invalid account type.'
    });
  }

  const query = role === 'agent'
    ? 'SELECT * FROM agents WHERE email = ?'
    : 'SELECT * FROM users WHERE email = ?';

  db.query(query, [email], (err, results) => {
    if (err) {
      console.error('Login database error:', err);
      return res.status(500).send({
        success: false,
        message: 'Database error during login.'
      });
    }

    if (results.length === 0) {
      return res.status(404).send({
        success: false,
        message: role === 'agent'
          ? 'Agent account not found.'
          : 'User account not found.'
      });
    }

    handleLogin(results[0], password, role, res);
  });
});

function handleLogin(user, password, role, res) {
  if (!bcrypt.compareSync(password, user.password)) {
    return res.status(400).send({
      success: false,
      message: 'Invalid password.'
    });
  }

  if (!user.verified) {
    return res.status(403).send({
      success: false,
      message: 'Please verify your email to log in.'
    });
  }

  const token = generateToken({
    id: user.id,
    role
  });

  return res.status(200).send({
    success: true,
    message: 'Login successful.',
    token,
    userId: role === 'user' ? user.id : null,
    agentId: role === 'agent' ? user.id : null,
    email: user.email,
    userRole: role,
    name: role === 'agent' ? user.name : user.username
  });
}

// POST /api/auth/verify-email
router.post('/verify-email', (req, res) => {
  const { email, verificationCode } = req.body;

  if (!email || !verificationCode) {
    return res.status(400).send({
      success: false,
      message: 'Please provide email and verification code.'
    });
  }

  const verifyCodeQuery = `
    SELECT * FROM email_verifications
    WHERE email = ? AND verification_code = ?
  `;

  db.query(verifyCodeQuery, [email, verificationCode], (err, results) => {
    if (err) {
      console.error('Verification lookup error:', err);
      return res.status(500).send({
        success: false,
        message: 'Database error while verifying code.'
      });
    }

    if (results.length === 0) {
      return res.status(400).send({
        success: false,
        message: 'Invalid verification code.'
      });
    }

    // Check the users table first, then the agents table.
    db.query(
      'UPDATE users SET verified = TRUE WHERE email = ?',
      [email],
      (userErr, userResult) => {
        if (userErr) {
          console.error('User verification update error:', userErr);
          return res.status(500).send({
            success: false,
            message: 'Could not update verification status.'
          });
        }

        const updateAgent = () => {
          db.query(
            'UPDATE agents SET verified = TRUE WHERE email = ?',
            [email],
            (agentErr, agentResult) => {
              if (agentErr) {
                console.error('Agent verification update error:', agentErr);
                return res.status(500).send({
                  success: false,
                  message: 'Could not update verification status.'
                });
              }

              if (agentResult.affectedRows === 0) {
                return res.status(404).send({
                  success: false,
                  message: 'No account found for this email.'
                });
              }

              finishVerification();
            }
          );
        };

        if (userResult.affectedRows > 0) {
          return finishVerification();
        }

        updateAgent();

        function finishVerification() {
          db.query(
            'DELETE FROM email_verifications WHERE email = ?',
            [email],
            (deleteErr) => {
              if (deleteErr) {
                console.error('Verification cleanup error:', deleteErr);
                return res.status(500).send({
                  success: false,
                  message: 'Email verified, but cleanup failed.'
                });
              }

              return res.status(200).send({
                success: true,
                message: 'Email verified successfully.'
              });
            }
          );
        }
      }
    );
  });
});

module.exports = router;
