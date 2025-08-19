const fetch = require('node-fetch');
const { v4: uuidv4 } = require('uuid');

class SalesforceService {
  constructor() {
    this.clientId = process.env.SF_CLIENT_ID;
    this.clientSecret = process.env.SF_CLIENT_SECRET;
    this.redirectUri = process.env.SF_REDIRECT_URI || 'http://localhost:3000/api/auth/callback';
    
    if (!this.clientId || !this.clientSecret) {
      throw new Error('Salesforce credentials not configured. Check SF_CLIENT_ID and SF_CLIENT_SECRET');
    }
  }

  // Authentification Username-Password Flow
  async authenticateUser(username, password, domain = 'login') {
    const loginUrl = this.getLoginUrl(domain);
    const tokenUrl = `${loginUrl}/services/oauth2/token`;

    try {
      const response = await fetch(tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'password',
          client_id: this.clientId,
          client_secret: this.clientSecret,
          username: username,
          password: password
        })
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error_description || 'Authentication failed');
      }

      const tokens = await response.json();
      
      // Enrichir avec des infos utilisateur
      const userInfo = await this.getUserInfo(tokens.access_token, tokens.instance_url);
      
      return {
        ...tokens,
        userInfo,
        expiresAt: Date.now() + (tokens.expires_in * 1000)
      };
    } catch (error) {
      const authError = new Error(`Salesforce authentication failed: ${error.message}`);
      authError.type = 'SALESFORCE_AUTH_ERROR';
      throw authError;
    }
  }

  // Refresh token
  async refreshAccessToken(refreshToken, instanceUrl) {
    const tokenUrl = `${instanceUrl}/services/oauth2/token`;

    try {
      const response = await fetch(tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: this.clientId,
          client_secret: this.clientSecret,
          refresh_token: refreshToken
        })
      });

      if (!response.ok) {
        throw new Error('Token refresh failed');
      }

      const tokens = await response.json();
      return {
        ...tokens,
        expiresAt: Date.now() + (tokens.expires_in * 1000)
      };
    } catch (error) {
      throw new Error(`Token refresh failed: ${error.message}`);
    }
  }

  // Obtenir les infos utilisateur
  async getUserInfo(accessToken, instanceUrl) {
    try {
      const response = await fetch(`${instanceUrl}/services/oauth2/userinfo`, {
        headers: {
          'Authorization': `Bearer ${accessToken}`
        }
      });

      if (!response.ok) {
        throw new Error('Failed to get user info');
      }

      return await response.json();
    } catch (error) {
      console.warn('Could not fetch user info:', error.message);
      return {};
    }
  }

  // ================================
  // CRUD OPERATIONS FOR LEADS
  // ================================

  // Créer un lead
  async createLead(accessToken, instanceUrl, leadData) {
    const salesforceLeadData = this.formatLeadForSalesforce(leadData);
    
    try {
      const response = await fetch(`${instanceUrl}/services/data/v58.0/sobjects/Lead`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(salesforceLeadData)
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error[0]?.message || 'Failed to create lead');
      }

      const result = await response.json();
      return result;
    } catch (error) {
      throw new Error(`Create lead failed: ${error.message}`);
    }
  }

  // Lire les leads (avec pagination et filtres)
  async getLeads(accessToken, instanceUrl, options = {}) {
    const {
      limit = 20,
      offset = 0,
      sortBy = 'CreatedDate',
      sortOrder = 'DESC',
      search = '',
      status = '',
      source = ''
    } = options;

    let query = `SELECT Id, FirstName, LastName, Company, Email, Phone, Status, LeadSource, 
                 CreatedDate, LastModifiedDate, External_Source__c, External_ID__c, 
                 Lead_Score__c, Data_Quality__c FROM Lead`;

    // Construire les conditions WHERE
    const conditions = [];
    
    if (search) {
      conditions.push(`(FirstName LIKE '%${search}%' OR LastName LIKE '%${search}%' OR Company LIKE '%${search}%' OR Email LIKE '%${search}%')`);
    }
    
    if (status) {
      conditions.push(`Status = '${status}'`);
    }
    
    if (source) {
      conditions.push(`LeadSource = '${source}'`);
    }

    if (conditions.length > 0) {
      query += ` WHERE ${conditions.join(' AND ')}`;
    }

    query += ` ORDER BY ${sortBy} ${sortOrder} LIMIT ${limit} OFFSET ${offset}`;

    try {
      const response = await fetch(`${instanceUrl}/services/data/v58.0/query/?q=${encodeURIComponent(query)}`, {
        headers: {
          'Authorization': `Bearer ${accessToken}`
        }
      });

      if (!response.ok) {
        throw new Error('Failed to fetch leads');
      }

      const result = await response.json();
      
      // Obtenir le total pour la pagination
      const totalCountQuery = `SELECT COUNT() FROM Lead${conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''}`;
      const countResponse = await fetch(`${instanceUrl}/services/data/v58.0/query/?q=${encodeURIComponent(totalCountQuery)}`, {
        headers: {
          'Authorization': `Bearer ${accessToken}`
        }
      });
      
      const countResult = await countResponse.json();
      
      return {
        leads: result.records,
        totalCount: countResult.totalSize,
        hasMore: !result.done,
        nextRecordsUrl: result.nextRecordsUrl
      };
    } catch (error) {
      throw new Error(`Fetch leads failed: ${error.message}`);
    }
  }

  // Lire un lead spécifique
  async getLeadById(accessToken, instanceUrl, leadId) {
    try {
      const response = await fetch(`${instanceUrl}/services/data/v58.0/sobjects/Lead/${leadId}`, {
        headers: {
          'Authorization': `Bearer ${accessToken}`
        }
      });

      if (!response.ok) {
        if (response.status === 404) {
          throw new Error('Lead not found');
        }
        throw new Error('Failed to fetch lead');
      }

      return await response.json();
    } catch (error) {
      throw new Error(`Fetch lead failed: ${error.message}`);
    }
  }

  // Mettre à jour un lead
  async updateLead(accessToken, instanceUrl, leadId, leadData) {
    const salesforceLeadData = this.formatLeadForSalesforce(leadData, true);
    
    try {
      const response = await fetch(`${instanceUrl}/services/data/v58.0/sobjects/Lead/${leadId}`, {
        method: 'PATCH',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(salesforceLeadData)
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error[0]?.message || 'Failed to update lead');
      }

      // Retourner le lead mis à jour
      return await this.getLeadById(accessToken, instanceUrl, leadId);
    } catch (error) {
      throw new Error(`Update lead failed: ${error.message}`);
    }
  }

  // Supprimer un lead
  async deleteLead(accessToken, instanceUrl, leadId) {
    try {
      const response = await fetch(`${instanceUrl}/services/data/v58.0/sobjects/Lead/${leadId}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${accessToken}`
        }
      });

      if (!response.ok) {
        if (response.status === 404) {
          throw new Error('Lead not found');
        }
        throw new Error('Failed to delete lead');
      }

      return { success: true, message: 'Lead deleted successfully' };
    } catch (error) {
      throw new Error(`Delete lead failed: ${error.message}`);
    }
  }

  // ================================
  // UTILITY METHODS
  // ================================

  // Formater les données lead pour Salesforce
  formatLeadForSalesforce(leadData, isUpdate = false) {
    const formatted = {
      FirstName: leadData.firstName,
      LastName: leadData.lastName,
      Company: leadData.company,
      Email: leadData.email,
      Phone: leadData.phone,
      Status: leadData.status || 'New',
      LeadSource: leadData.source || 'Web',
      Title: leadData.title,
      Website: leadData.website,
      City: leadData.city,
      State: leadData.state,
      Country: leadData.country,
      Description: leadData.description
    };

    // Ajouter les champs personnalisés
    if (!isUpdate) {
      formatted.External_Source__c = 'LeadMaster Pro';
      formatted.External_ID__c = leadData.externalId || uuidv4();
      formatted.Import_Timestamp__c = new Date().toISOString();
    }
    
    formatted.Lead_Score__c = leadData.score || 0;
    formatted.Data_Quality__c = leadData.quality || 'Good';
    formatted.Last_Sync__c = new Date().toISOString();

    // Supprimer les valeurs undefined/null
    Object.keys(formatted).forEach(key => {
      if (formatted[key] === undefined || formatted[key] === null || formatted[key] === '') {
        delete formatted[key];
      }
    });

    return formatted;
  }

  // Obtenir les métadonnées des leads (pour les filtres)
  async getLeadMetadata(accessToken, instanceUrl) {
    try {
      const response = await fetch(`${instanceUrl}/services/data/v58.0/sobjects/Lead/describe`, {
        headers: {
          'Authorization': `Bearer ${accessToken}`
        }
      });

      if (!response.ok) {
        throw new Error('Failed to fetch lead metadata');
      }

      const metadata = await response.json();
      
      // Extraire les picklist values
      const statusValues = metadata.fields.find(f => f.name === 'Status')?.picklistValues || [];
      const sourceValues = metadata.fields.find(f => f.name === 'LeadSource')?.picklistValues || [];
      
      return {
        statusOptions: statusValues.map(v => ({ label: v.label, value: v.value })),
        sourceOptions: sourceValues.map(v => ({ label: v.label, value: v.value }))
      };
    } catch (error) {
      console.warn('Could not fetch metadata:', error.message);
      return {
        statusOptions: [],
        sourceOptions: []
      };
    }
  }

  // Dashboard statistics
  async getDashboardStats(accessToken, instanceUrl) {
    try {
      const queries = [
        "SELECT COUNT() FROM Lead WHERE CreatedDate = TODAY",
        "SELECT COUNT() FROM Lead WHERE CreatedDate = THIS_WEEK",
        "SELECT COUNT() FROM Lead WHERE CreatedDate = THIS_MONTH",
        "SELECT Status, COUNT(Id) total FROM Lead WHERE CreatedDate = THIS_MONTH GROUP BY Status",
        "SELECT LeadSource, COUNT(Id) total FROM Lead WHERE CreatedDate = THIS_MONTH GROUP BY LeadSource"
      ];

      const results = await Promise.all(
        queries.map(async (query) => {
          const response = await fetch(`${instanceUrl}/services/data/v58.0/query/?q=${encodeURIComponent(query)}`, {
            headers: {
              'Authorization': `Bearer ${accessToken}`
            }
          });
          return response.json();
        })
      );

      return {
        todayCount: results[0].totalSize,
        weekCount: results[1].totalSize,
        monthCount: results[2].totalSize,
        statusBreakdown: results[3].records,
        sourceBreakdown: results[4].records
      };
    } catch (error) {
      throw new Error(`Dashboard stats failed: ${error.message}`);
    }
  }

  // Helper pour obtenir l'URL de login
  getLoginUrl(domain) {
    const urls = {
      'login': 'https://login.salesforce.com',
      'test': 'https://test.salesforce.com'
    };
    
    if (domain && !urls[domain]) {
      return `https://${domain}.my.salesforce.com`;
    }
    
    return urls[domain] || urls.login;
  }
}

module.exports = new SalesforceService();