
require('dotenv').config();

const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const router = express.Router();
const db = require('../db');

// ==========================================
// CONFIGURATION
// ==========================================

const CODE_EXPIRY_MINUTES = 15;
const PASSWORD_MIN_LENGTH = 8;

const generateVerificationCode = () =>
  crypto.randomInt(100000, 1000000).toString();

const generateToken = (user) => {
  return jwt.sign(
    { id: user.id, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
};

const getExpiryDate = () =>
  new Date(Date.now() + CODE_EXPIRY_MINUTES * 60 * 1000);

// Promise wrapper for database queries
const query = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (err, results) => {
      if (err) return reject(err);
      resolve(results);
    });
  });
};

// ==========================================
// BREVO EMAIL SERVICE
// ==========================================

async function sendBrevoEmail({ to, subject, text, html }) {
  if (
    !process.env.BREVO_API_KEY ||
    !process.env.BREVO_SENDER_EMAIL
  ) {
    throw new Error('Brevo email configuration is missing.');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(
      'https://api.brevo.com/v3/smtp/email',
      {
        method: 'POST',
        signal: controller.signal,
        headers: {
          accept: 'application/json',
          'api-key': process.env.BREVO_API_KEY,
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          sender: {
            name: process.env.BREVO_SENDER_NAME || 'Renty',
            email: process.env.BREVO_SENDER_EMAIL
          },
          to: [{ email: to }],
          subject,
          textContent: text,
          htmlContent: html
        })
      }
    );

    const responseText = await response.text();

    let result = {};

    try {
      result = responseText ? JSON.parse(responseText) : {};
    } catch {
      result = { message: responseText };
    }

    if (!response.ok) {
      throw new Error(
        result.message || `Brevo returned HTTP ${response.status}`
      );
    }

    return result;

  } finally {
    clearTimeout(timeout);
  }
}

// ==========================================
// EMAIL TEMPLATES
// ==========================================

function verificationEmail(code) {
  return {
    subject: 'Verify Your Renty Account',
    text: `Your Renty verification code is ${code}. It expires in 15 minutes.`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:500px;margin:auto;padding:25px;">
        <h2>Welcome to Renty!</h2>
        <p>Thank you for creating an account.</p>
        <p>Your email verification code is:</p>
        <h1 style="letter-spacing:8px;color:#2563eb;">${code}</h1>
        <p>This code expires in 15 minutes.</p>
        <p>If you did not create this account, you can ignore this email.</p>
      </div>
    `
  };
}

function passwordResetEmail(code) {
  return {
    subject: 'Reset Your Renty Password',
    text: `Your Renty password reset code is ${code}. It expires in 15 minutes.`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:500px;margin:auto;padding:25px;">
        <h2>Password Reset Request</h2>
        <p>We received a request to reset your Renty password.</p>
        <p>Your password reset code is:</p>
        <h1 style="letter-spacing:8px;color:#2563eb;">${code}</h1>
        <p>This code expires in 15 minutes.</p>
        <p>If you did not request a password reset, ignore this email.</p>
      </div>
    `
  };
}

// ==========================================
// ACCOUNT HELPERS
// ==========================================

async function findAccount(email, role) {
  const table = role === 'agent' ? 'agents' : 'users';

  const results = await query(
    `SELECT * FROM ${table} WHERE email = ? LIMIT 1`,
    [email]
  );

  return results.length ? results[0] : null;
}

function validRole(role) {
  return ['user', 'agent'].includes(role);
}

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

// ==========================================
// REGISTER
// POST /api/auth/register
// ==========================================

router.post('/register', async (req, res) => {
  try {
    const { username, password, role } = req.body;
    const email = normalizeEmail(req.body.email);

    if (!username || !email || !password || !role) {
      return res.status(400).send({
        success: false,
        message: 'Please fill in all fields.'
      });
    }

    if (!validRole(role)) {
      return res.status(400).send({
        success: false,
        message: 'Invalid account type.'
      });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).send({
        success: false,
        message: 'Please provide a valid email address.'
      });
    }

    if (
      typeof password !== 'string' ||
      password.length < PASSWORD_MIN_LENGTH
    ) {
      return res.status(400).send({
        success: false,
        message: 'Password must contain at least 8 characters.'
      });
    }

    if (
      !process.env.JWT_SECRET ||
      !process.env.BREVO_API_KEY ||
      !process.env.BREVO_SENDER_EMAIL
    ) {
      console.error('Required environment variables are missing.');

      return res.status(500).send({
        success: false,
        message: 'Server configuration error.'
      });
    }

    const existing = await findAccount(email, role);

    if (existing) {
      return res.status(409).send({
        success: false,
        message: 'Email already exists. Please log in or request a verification email.'
      });
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    const insertQuery = role === 'user'
      ? `INSERT INTO users
         (username, email, password, role, verified)
         VALUES (?, ?, ?, ?, FALSE)`
      : `INSERT INTO agents
         (name, email, password, role, verified)
         VALUES (?, ?, ?, ?, FALSE)`;

    await query(insertQuery, [
      username.trim(),
      email,
      hashedPassword,
      role
    ]);

    const verificationCode = generateVerificationCode();

    await query(
      `INSERT INTO email_verifications
       (email, verification_code, expires_at)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE
       verification_code = VALUES(verification_code),
       expires_at = VALUES(expires_at)`,
      [email, verificationCode, getExpiryDate()]
    );

    try {
      const mail = verificationEmail(verificationCode);

      const result = await sendBrevoEmail({
        to: email,
        ...mail
      });

      console.log('Brevo verification email accepted:', result.messageId);

      return res.status(201).send({
        success: true,
        message: `Account created. Verification code sent to ${email}.`
      });

    } catch (emailError) {
      console.error('BREVO REGISTRATION EMAIL ERROR:', emailError);

      // Keep the unverified account so the user can request
      // another verification email without registering again.

      return res.status(503).send({
        success: false,
        message: 'Your account was created, but the verification email could not be sent. Please request another verification email.',
        canResendVerification: true
      });
    }

  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).send({
        success: false,
        message: 'Email already exists.'
      });
    }

    console.error('REGISTRATION ERROR:', error);

    return res.status(500).send({
      success: false,
      message: 'Registration failed. Please try again.'
    });
  }
});

// ==========================================
// RESEND VERIFICATION EMAIL
// POST /api/auth/resend-verification
// ==========================================

router.post('/resend-verification', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const { role } = req.body;

    if (!email || !validRole(role)) {
      return res.status(400).send({
        success: false,
        message: 'Please provide a valid email and account type.'
      });
    }

    const account = await findAccount(email, role);

    if (!account) {
      return res.status(404).send({
        success: false,
        message: 'Account not found.'
      });
    }

    if (account.verified) {
      return res.status(400).send({
        success: false,
        message: 'This email is already verified.'
      });
    }

    const code = generateVerificationCode();

    await query(
      `INSERT INTO email_verifications
       (email, verification_code, expires_at)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE
       verification_code = VALUES(verification_code),
       expires_at = VALUES(expires_at)`,
      [email, code, getExpiryDate()]
    );

    const mail = verificationEmail(code);

    const result = await sendBrevoEmail({
      to: email,
      ...mail
    });

    console.log('Verification email resent:', result.messageId);

    return res.status(200).send({
      success: true,
      message: 'A new verification code has been sent.'
    });

  } catch (error) {
    console.error('RESEND VERIFICATION ERROR:', error);

    return res.status(503).send({
      success: false,
      message: 'Could not send verification email. Please try again later.'
    });
  }
});

// ==========================================
// VERIFY EMAIL
// POST /api/auth/verify-email
// ==========================================

router.post('/verify-email', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const { verificationCode, role } = req.body;

    if (!email || !verificationCode || !validRole(role)) {
      return res.status(400).send({
        success: false,
        message: 'Please provide email, verification code and account type.'
      });
    }

    const codes = await query(
      `SELECT * FROM email_verifications
       WHERE email = ?
       AND verification_code = ?
       AND expires_at > NOW()
       LIMIT 1`,
      [email, String(verificationCode)]
    );

    if (!codes.length) {
      return res.status(400).send({
        success: false,
        message: 'Invalid or expired verification code.'
      });
    }

    const table = role === 'agent' ? 'agents' : 'users';

    const result = await query(
      `UPDATE ${table} SET verified = TRUE WHERE email = ?`,
      [email]
    );

    if (result.affectedRows === 0) {
      return res.status(404).send({
        success: false,
        message: 'Account not found.'
      });
    }

    await query(
      'DELETE FROM email_verifications WHERE email = ?',
      [email]
    );

    return res.status(200).send({
      success: true,
      message: 'Email verified successfully. You can now log in.'
    });

  } catch (error) {
    console.error('EMAIL VERIFICATION ERROR:', error);

    return res.status(500).send({
      success: false,
      message: 'Could not verify email. Please try again.'
    });
  }
});

// ==========================================
// LOGIN
// POST /api/auth/login
// ==========================================

router.post('/login', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const { password, role } = req.body;

    if (!email || !password || !validRole(role)) {
      return res.status(400).send({
        success: false,
        message: 'Please provide email, password and account type.'
      });
    }

    const user = await findAccount(email, role);

    if (!user) {
      return res.status(404).send({
        success: false,
        message: role === 'agent'
          ? 'Agent account not found.'
          : 'User account not found.'
      });
    }

    const passwordMatches = await bcrypt.compare(
      password,
      user.password
    );

    if (!passwordMatches) {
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

  } catch (error) {
    console.error('LOGIN ERROR:', error);

    return res.status(500).send({
      success: false,
      message: 'Login failed. Please try again.'
    });
  }
});

// ==========================================
// FORGOT PASSWORD
// POST /api/auth/forgot-password
// ==========================================

router.post('/forgot-password', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const { role } = req.body;

    if (!email || !validRole(role)) {
      return res.status(400).send({
        success: false,
        message: 'Please provide your email and account type.'
      });
    }

    const account = await findAccount(email, role);

    // Do not reveal whether an email exists.
    if (!account || !account.verified) {
      return res.status(200).send({
        success: true,
        message: 'If a verified account exists, a password reset code will be sent.'
      });
    }

    const code = generateVerificationCode();

    await query(
      `INSERT INTO password_resets
       (email, role, reset_code, expires_at)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
       reset_code = VALUES(reset_code),
       expires_at = VALUES(expires_at)`,
      [email, role, code, getExpiryDate()]
    );

    const mail = passwordResetEmail(code);

    await sendBrevoEmail({
      to: email,
      ...mail
    });

    return res.status(200).send({
      success: true,
      message: 'Password reset code sent to your email.'
    });

  } catch (error) {
    console.error('FORGOT PASSWORD ERROR:', error);

    return res.status(503).send({
      success: false,
      message: 'Could not send password reset email. Please try again.'
    });
  }
});

// ==========================================
// RESET PASSWORD
// POST /api/auth/reset-password
// ==========================================

router.post('/reset-password', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const { role, resetCode, newPassword } = req.body;

    if (!email || !validRole(role) || !resetCode || !newPassword) {
      return res.status(400).send({
        success: false,
        message: 'Please provide email, account type, reset code and new password.'
      });
    }

    if (
      typeof newPassword !== 'string' ||
      newPassword.length < PASSWORD_MIN_LENGTH
    ) {
      return res.status(400).send({
        success: false,
        message: 'New password must contain at least 8 characters.'
      });
    }

    const codes = await query(
      `SELECT * FROM password_resets
       WHERE email = ?
       AND role = ?
       AND reset_code = ?
       AND expires_at > NOW()
       LIMIT 1`,
      [email, role, String(resetCode)]
    );

    if (!codes.length) {
      return res.status(400).send({
        success: false,
        message: 'Invalid or expired password reset code.'
      });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 12);

    const table = role === 'agent' ? 'agents' : 'users';

    const result = await query(
      `UPDATE ${table} SET password = ? WHERE email = ?`,
      [hashedPassword, email]
    );

    if (result.affectedRows === 0) {
      return res.status(404).send({
        success: false,
        message: 'Account not found.'
      });
    }

    await query(
      'DELETE FROM password_resets WHERE email = ? AND role = ?',
      [email, role]
    );

    return res.status(200).send({
      success: true,
      message: 'Password reset successfully. You can now log in.'
    });

  } catch (error) {
    console.error('RESET PASSWORD ERROR:', error);

    return res.status(500).send({
      success: false,
      message: 'Could not reset password. Please try again.'
    });
  }
});

module.exports = router;
