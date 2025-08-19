const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');

class SessionService {
  constructor() {
    this.sessions = new Map(); // En production: utiliser Redis
    this.jwtSecret = process.env.JWT_SECRET || 'your-super-secret-jwt-key';
    this.sessionTimeout = 24 * 60 * 60 * 1000; // 24 heures
  }

  init() {
    console.log('🔐 Session service initialized');
    
    // Nettoyage périodique des sessions expirées
    setInterval(() => {
      this.cleanupExpiredSessions();
    }, 60 * 60 * 1000); // Toutes les heures
  }

  // Créer une nouvelle session
  createSession(salesforceTokens) {
    const sessionId = uuidv4();
    const sessionData = {
      id: sessionId,
      accessToken: salesforceTokens.access_token,
      refreshToken: salesforceTokens.refresh_token,
      instanceUrl: salesforceTokens.instance_url,
      userId: salesforceTokens.id,
      userInfo: salesforceTokens.userInfo || {},
      expiresAt: salesforceTokens.expiresAt,
      createdAt: Date.now(),
      lastActivity: Date.now()
    };

    this.sessions.set(sessionId, sessionData);

    // Créer un JWT pour le client
    const token = jwt.sign(
      { sessionId, userId: sessionData.userId },
      this.jwtSecret,
      { expiresIn: '24h' }
    );

    console.log(` Session created for user: ${sessionData.userInfo.preferred_username || sessionData.userId}`);
    
    return {
      token,
      sessionId,
      expiresIn: 24 * 60 * 60, // 24 heures en secondes
      userInfo: sessionData.userInfo
    };
  }

  // Valider et récupérer une session
  async validateSession(token) {
    try {
      const decoded = jwt.verify(token, this.jwtSecret);
      const session = this.sessions.get(decoded.sessionId);

      if (!session) {
        throw new Error('Session not found');
      }

      // Vérifier si la session a expiré
      if (Date.now() > session.createdAt + this.sessionTimeout) {
        this.sessions.delete(decoded.sessionId);
        throw new Error('Session expired');
      }

      // Vérifier si le token Salesforce a expiré
      if (Date.now() >= session.expiresAt) {
        // Essayer de rafraîchir le token
        try {
          const salesforceService = require('./salesforceService');
          const newTokens = await salesforceService.refreshAccessToken(
            session.refreshToken,
            session.instanceUrl
          );

          // Mettre à jour la session
          session.accessToken = newTokens.access_token;
          session.expiresAt = newTokens.expiresAt;
          session.lastActivity = Date.now();

          console.log(`🔄 Token refreshed for session: ${decoded.sessionId}`);
        } catch (error) {
          console.error('Token refresh failed:', error.message);
          this.sessions.delete(decoded.sessionId);
          throw new Error('Token refresh failed');
        }
      }

      // Mettre à jour la dernière activité
      session.lastActivity = Date.now();

      return session;
    } catch (error) {
      if (error.name === 'JsonWebTokenError') {
        throw new Error('Invalid token');
      }
      if (error.name === 'TokenExpiredError') {
        throw new Error('Token expired');
      }
      throw error;
    }
  }

  // Supprimer une session (logout)
  destroySession(token) {
    try {
      const decoded = jwt.verify(token, this.jwtSecret);
      const session = this.sessions.get(decoded.sessionId);
      
      if (session) {
        this.sessions.delete(decoded.sessionId);
        console.log(`🚪 Session destroyed: ${decoded.sessionId}`);
        return true;
      }
      
      return false;
    } catch (error) {
      console.warn('Error destroying session:', error.message);
      return false;
    }
  }

  // Obtenir les informations de session
  getSessionInfo(token) {
    try {
      const decoded = jwt.verify(token, this.jwtSecret);
      const session = this.sessions.get(decoded.sessionId);

      if (!session) {
        return null;
      }

      return {
        sessionId: session.id,
        userInfo: session.userInfo,
        instanceUrl: session.instanceUrl,
        createdAt: session.createdAt,
        lastActivity: session.lastActivity,
        isActive: Date.now() < session.createdAt + this.sessionTimeout
      };
    } catch (error) {
      return null;
    }
  }

  // Mettre à jour les informations utilisateur
  updateUserInfo(sessionId, userInfo) {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.userInfo = { ...session.userInfo, ...userInfo };
      session.lastActivity = Date.now();
    }
  }

  // Nettoyage des sessions expirées
  cleanupExpiredSessions() {
    const now = Date.now();
    let cleanedCount = 0;

    for (const [sessionId, session] of this.sessions.entries()) {
      if (now > session.createdAt + this.sessionTimeout) {
        this.sessions.delete(sessionId);
        cleanedCount++;
      }
    }

    if (cleanedCount > 0) {
      console.log(`🧹 Cleaned up ${cleanedCount} expired sessions`);
    }
  }

  // Obtenir les statistiques des sessions
  getStats() {
    const now = Date.now();
    const sessions = Array.from(this.sessions.values());
    
    const activeCount = sessions.filter(s => 
      now < s.createdAt + this.sessionTimeout
    ).length;

    const recentActivity = sessions.filter(s => 
      now - s.lastActivity < 60 * 60 * 1000 // Dernière heure
    ).length;

    return {
      totalSessions: this.sessions.size,
      activeSessions: activeCount,
      recentActivity,
      averageSessionDuration: sessions.length > 0 ? 
        sessions.reduce((sum, s) => sum + (s.lastActivity - s.createdAt), 0) / sessions.length : 0
    };
  }

  // Nettoyer toutes les sessions (shutdown)
  async cleanup() {
    console.log(`🧹 Cleaning up ${this.sessions.size} sessions...`);
    this.sessions.clear();
  }

  // Lister toutes les sessions actives (pour debug/admin)
  getActiveSessions() {
    const now = Date.now();
    return Array.from(this.sessions.entries())
      .filter(([_, session]) => now < session.createdAt + this.sessionTimeout)
      .map(([sessionId, session]) => ({
        sessionId,
        userInfo: session.userInfo,
        createdAt: new Date(session.createdAt).toISOString(),
        lastActivity: new Date(session.lastActivity).toISOString(),
        instanceUrl: session.instanceUrl
      }));
  }

  // Révoquer une session spécifique (pour admin)
  revokeSession(sessionId) {
    const session = this.sessions.get(sessionId);
    if (session) {
      this.sessions.delete(sessionId);
      console.log(`❌ Session revoked by admin: ${sessionId}`);
      return true;
    }
    return false;
  }

  // Vérifier si une session existe
  sessionExists(sessionId) {
    return this.sessions.has(sessionId);
  }

  // Obtenir la session raw (pour debugging)
  getRawSession(sessionId) {
    return this.sessions.get(sessionId);
  }
}

module.exports = new SessionService();