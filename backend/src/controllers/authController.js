const salesforceService = require('../services/salesforceService');
const sessionService = require('../services/sessionService');
const Joi = require('joi');

// Validation schemas
const loginSchema = Joi.object({
  username: Joi.string().email().required(),
  password: Joi.string().min(8).required(),
  domain: Joi.string().default('login').allow('login', 'test', '').optional(),
  rememberMe: Joi.boolean().default(false)
});

class AuthController {
  // Login avec username/password
  async login(req, res, next) {
    try {
      // Validation des données
      const { error, value } = loginSchema.validate(req.body);
      if (error) {
        return res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: error.details.map(d => d.message)
        });
      }

      const { username, password, domain, rememberMe } = value;

      console.log(`🔐 Login attempt for: ${username} (domain: ${domain})`);

      // Authentification avec Salesforce
      const salesforceTokens = await salesforceService.authenticateUser(
        username, 
        password, 
        domain
      );

      // Créer une session
      const session = sessionService.createSession(salesforceTokens);

      // Configuration du cookie si rememberMe
      const cookieOptions = {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: rememberMe ? 30 * 24 * 60 * 60 * 1000 : undefined // 30 jours si remember me
      };

      // Définir le cookie
      res.cookie('auth_token', session.token, cookieOptions);

      console.log(`✅ Login successful for: ${username}`);

      res.json({
        success: true,
        message: 'Login successful',
        token: session.token,
        expiresIn: session.expiresIn,
        user: {
          id: session.userInfo.user_id,
          name: session.userInfo.name,
          email: session.userInfo.email,
          username: session.userInfo.preferred_username,
          organizationId: session.userInfo.organization_id,
          profilePicture: session.userInfo.picture
        },
        salesforce: {
          instanceUrl: salesforceTokens.instance_url,
          orgId: session.userInfo.organization_id
        }
      });

    } catch (error) {
      console.error('Login error:', error.message);
      
      if (error.type === 'SALESFORCE_AUTH_ERROR') {
        return res.status(401).json({
          success: false,
          error: 'Authentication failed',
          message: 'Invalid Salesforce credentials or insufficient permissions',
          details: error.message
        });
      }

      next(error);
    }
  }

  // Logout
  async logout(req, res) {
    try {
      const token = req.headers.authorization?.replace('Bearer ', '') || 
                   req.cookies?.auth_token;

      if (token) {
        const destroyed = sessionService.destroySession(token);
        if (destroyed) {
          console.log('🚪 User logged out successfully');
        }
      }

      // Supprimer le cookie
      res.clearCookie('auth_token');

      res.json({
        success: true,
        message: 'Logout successful'
      });

    } catch (error) {
      console.error('Logout error:', error.message);
      res.status(500).json({
        success: false,
        error: 'Logout failed',
        message: error.message
      });
    }
  }

  // Vérifier le statut de la session
  async getStatus(req, res) {
    try {
      const token = req.headers.authorization?.replace('Bearer ', '') || 
                   req.cookies?.auth_token;

      if (!token) {
        return res.status(401).json({
          success: false,
          authenticated: false,
          message: 'No token provided'
        });
      }

      const session = await sessionService.validateSession(token);
      const sessionInfo = sessionService.getSessionInfo(token);

      res.json({
        success: true,
        authenticated: true,
        user: {
          id: session.userInfo.user_id,
          name: session.userInfo.name,
          email: session.userInfo.email,
          username: session.userInfo.preferred_username,
          organizationId: session.userInfo.organization_id,
          profilePicture: session.userInfo.picture
        },
        session: {
          createdAt: sessionInfo.createdAt,
          lastActivity: sessionInfo.lastActivity,
          instanceUrl: sessionInfo.instanceUrl
        },
        salesforce: {
          instanceUrl: session.instanceUrl,
          connected: true
        }
      });

    } catch (error) {
      console.error('Status check error:', error.message);
      
      res.status(401).json({
        success: false,
        authenticated: false,
        message: error.message
      });
    }
  }

  // Refresh token
  async refresh(req, res, next) {
    try {
      const token = req.headers.authorization?.replace('Bearer ', '') || 
                   req.cookies?.auth_token;

      if (!token) {
        return res.status(401).json({
          success: false,
          error: 'No token provided'
        });
      }

      // Valider la session (cela rafraîchira automatiquement le token SF si nécessaire)
      const session = await sessionService.validateSession(token);

      res.json({
        success: true,
        message: 'Token refreshed successfully',
        token: token, // Le même token JWT, mais les tokens SF sont rafraîchis en arrière-plan
        user: {
          id: session.userInfo.user_id,
          name: session.userInfo.name,
          email: session.userInfo.email,
          username: session.userInfo.preferred_username
        }
      });

    } catch (error) {
      console.error('Token refresh error:', error.message);
      
      res.status(401).json({
        success: false,
        error: 'Token refresh failed',
        message: error.message
      });
    }
  }

  // Test de connexion Salesforce
  async testConnection(req, res, next) {
    try {
      const session = req.session; // Vient du middleware auth

      // Tester avec une requête simple
      const testResult = await salesforceService.getLeadMetadata(
        session.accessToken, 
        session.instanceUrl
      );

      res.json({
        success: true,
        message: 'Salesforce connection is working',
        instanceUrl: session.instanceUrl,
        metadata: testResult,
        timestamp: new Date().toISOString()
      });

    } catch (error) {
      console.error('Connection test error:', error.message);
      next(error);
    }
  }

  // Obtenir les informations utilisateur étendues
  async getUserProfile(req, res, next) {
    try {
      const session = req.session;

      // Requête pour obtenir plus d'infos utilisateur depuis Salesforce
      const userQuery = `SELECT Id, Name, Email, Username, TimeZoneSidKey, 
                         LocaleSidKey, LanguageLocaleKey, ProfileId, 
                         UserRoleId, IsActive FROM User WHERE Id = '${session.userId}'`;

      const response = await fetch(`${session.instanceUrl}/services/data/v58.0/query/?q=${encodeURIComponent(userQuery)}`, {
        headers: {
          'Authorization': `Bearer ${session.accessToken}`
        }
      });

      if (!response.ok) {
        throw new Error('Failed to fetch user profile');
      }

      const result = await response.json();
      const userRecord = result.records[0];

      res.json({
        success: true,
        profile: {
          salesforceId: userRecord.Id,
          name: userRecord.Name,
          email: userRecord.Email,
          username: userRecord.Username,
          timezone: userRecord.TimeZoneSidKey,
          locale: userRecord.LocaleSidKey,
          language: userRecord.LanguageLocaleKey,
          isActive: userRecord.IsActive,
          instanceUrl: session.instanceUrl,
          organizationId: session.userInfo.organization_id
        }
      });

    } catch (error) {
      console.error('Get user profile error:', error.message);
      next(error);
    }
  }

  // Changer de mot de passe (via Salesforce)
  async changePassword(req, res, next) {
    try {
      // Note: Salesforce ne permet pas de changer le mot de passe via API REST
      // Cette fonctionnalité nécessiterait l'utilisation de l'API SOAP ou 
      // rediriger l'utilisateur vers l'interface Salesforce

      res.json({
        success: false,
        message: 'Password change must be done through Salesforce interface',
        redirectUrl: `${req.session.instanceUrl}/lightning/settings/personal/ChangePassword/home`
      });

    } catch (error) {
      console.error('Change password error:', error.message);
      next(error);
    }
  }

  // Obtenir les sessions actives (pour admin/debug)
  async getActiveSessions(req, res) {
    try {
      // Vérifier si l'utilisateur est admin (basique)
      const session = req.session;
      if (!session.userInfo.name?.includes('Admin')) {
        return res.status(403).json({
          success: false,
          error: 'Insufficient permissions'
        });
      }

      const activeSessions = sessionService.getActiveSessions();
      const stats = sessionService.getStats();

      res.json({
        success: true,
        stats,
        sessions: activeSessions
      });

    } catch (error) {
      console.error('Get active sessions error:', error.message);
      res.status(500).json({
        success: false,
        error: 'Failed to get active sessions',
        message: error.message
      });
    }
  }
}

module.exports = new AuthController();