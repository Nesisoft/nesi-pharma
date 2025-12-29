# Nesisoft Pharmacy Management System - Comprehensive Analysis

**Prepared for**: Nesisoft
**Date**: December 25, 2025
**System Version**: Current (analyzed from codebase)

---

## Table of Contents

1. [Executive Summary](#executive-summary)
2. [Part 1: Feature Analysis & Competitive Positioning](#part-1-feature-analysis--competitive-positioning)
3. [Part 2: License Management for Desktop App Transition](#part-2-license-management-for-desktop-app-transition)
4. [Part 3: SQLite Implementation Strategy](#part-3-sqlite-implementation-strategy)
5. [Implementation Roadmap](#implementation-roadmap)

---

## Executive Summary

Your Pharmacy Management System is a **well-architected, feature-rich application** with strong fundamentals. However, transitioning from a web-based IndexedDB system to a professional desktop application with offline-first capabilities and proper licensing requires significant architectural changes.

**Key Findings**:
- ✅ **Strong foundation**: 24 database tables, comprehensive POS, robust RBAC
- ⚠️ **License management**: Currently client-side only - needs complete rebuild for desktop
- ⚠️ **Architecture**: Requires backend API layer for production-grade desktop app
- 🎯 **Competitive gap**: Missing purchase orders, advanced inventory, and integrations

---

## Part 1: Feature Analysis & Competitive Positioning

### 1.1 What's Currently Implemented ✅

#### **Core Strengths**

| Feature Area | Implementation Status | Grade |
|-------------|----------------------|-------|
| Point of Sale | Excellent - Fast, barcode scanning, multiple payments | A+ |
| Inventory Management | Good - Batch tracking, expiry management, multi-location | A |
| Product Management | Good - Categories, barcodes, bulk import/export | A |
| User Management | Excellent - RBAC, granular permissions, 4 roles | A+ |
| Sales & Returns | Excellent - Full refunds, partial returns, inventory restoration | A+ |
| Prescription Management | Good - Dispensing workflow, partial filling | A |
| Cash Reconciliation | Excellent - Session management, variance tracking | A+ |
| Reporting | Good - Sales, inventory, profit margins | B+ |
| Audit Trail | Excellent - Complete activity logging | A+ |
| Licensing System | Good concept - 4 tiers with feature gating | B (needs hardening) |

#### **Implemented Features (24 Major Components)**

1. ✅ Multi-user POS with cart holding
2. ✅ Product catalog with categories
3. ✅ Batch & expiry tracking
4. ✅ Multiple payment methods (Cash, Card, Mobile Money)
5. ✅ Customer database
6. ✅ Prescription dispensing
7. ✅ Returns & refunds processing
8. ✅ Cash drawer reconciliation
9. ✅ Stock adjustments with reason codes
10. ✅ Low stock & expiry alerts
11. ✅ Role-based access control
12. ✅ Granular permissions (60+ permissions)
13. ✅ Audit logging
14. ✅ Sales reports & analytics
15. ✅ CSV/Excel export
16. ✅ Bulk product import
17. ✅ Receipt printing
18. ✅ Dark/Light theme
19. ✅ Multi-branch support
20. ✅ Barcode scanning
21. ✅ Google Drive backup
22. ✅ Sentry error tracking integration
23. ✅ In-app user guide
24. ✅ Browser notifications

---

### 1.2 Critical Gaps & Missing Features ⚠️

#### **High Priority - Missing Core Features**

| Missing Feature | Impact | Competitor Standard | Priority |
|----------------|--------|-------------------|----------|
| **Purchase Orders** | Cannot order from suppliers | Yes - All competitors | 🔴 Critical |
| **Goods Receiving** | No inventory receiving workflow | Yes - All competitors | 🔴 Critical |
| **Supplier Invoicing** | No accounts payable tracking | Yes - Most competitors | 🔴 Critical |
| **Barcode Label Printing** | Manual label creation | Yes - Standard feature | 🟡 High |
| **Email/SMS Notifications** | Limited customer communication | Yes - Standard feature | 🟡 High |
| **Payment Integration** | Manual card processing | Yes - Modern requirement | 🟡 High |
| **Multi-warehouse Transfer** | Can't move stock between branches | Yes - Enterprise feature | 🟡 High |
| **Drug Interaction Checking** | Safety risk | Yes - Premium feature | 🟡 High |
| **Insurance Claims** | No insurance billing | Yes - Premium feature | 🟢 Medium |
| **Loyalty Programs** | No customer retention tools | Yes - Premium feature | 🟢 Medium |

#### **Backend Infrastructure Gaps**

1. ❌ **No server-side validation** - All logic client-side
2. ❌ **No real-time sync** - Cannot sync across devices
3. ❌ **No cloud backup** - Only local Google Drive export
4. ❌ **No centralized reporting** - Cannot aggregate multi-branch data
5. ❌ **No remote updates** - Cannot push updates to installations
6. ❌ **No license server** - Keys can be generated client-side
7. ❌ **No API for integrations** - Cannot integrate with external systems

#### **Security & Compliance Gaps**

1. ❌ **No data encryption at rest** - IndexedDB stores plain data
2. ❌ **No encryption in transit** - No HTTPS enforcement layer
3. ❌ **No secure key storage** - Licenses stored in browser
4. ❌ **No audit log protection** - Logs can be tampered with
5. ❌ **No HIPAA/GDPR compliance tools** - No data privacy controls
6. ❌ **No automated backups** - Relies on user action
7. ❌ **No disaster recovery** - No backup/restore from cloud

---

### 1.3 What Must Be Improved 🔧

#### **1. Architecture Overhaul (Critical)**

**Current**: 100% client-side with IndexedDB
**Required**: Electron desktop app with SQLite + Backend API

**Why**:
- Browser storage limits (typically 50-100MB)
- No data security or encryption
- Cannot enforce licensing server-side
- No multi-device synchronization
- Performance issues with large datasets

**Recommendation**:
```
┌─────────────────────────────────────┐
│   Desktop App (Electron/Tauri)     │
│                                     │
│  ┌──────────────────────────────┐  │
│  │   React Frontend (Current)   │  │
│  └──────────────┬───────────────┘  │
│                 │                   │
│  ┌──────────────▼───────────────┐  │
│  │   Local API Layer (Express)  │  │
│  └──────────────┬───────────────┘  │
│                 │                   │
│  ┌──────────────▼───────────────┐  │
│  │   SQLite Database (Encrypted)│  │
│  └──────────────────────────────┘  │
└─────────────────────────────────────┘
         │
         │ (Optional Cloud Sync)
         ▼
┌─────────────────────────────────────┐
│   Cloud Backend (Optional)          │
│   - License Server                  │
│   - Multi-device Sync               │
│   - Cloud Backups                   │
│   - Analytics                       │
└─────────────────────────────────────┘
```

#### **2. Data Management Improvements**

| Area | Current | Improved |
|------|---------|----------|
| **Search** | Linear scan | Full-text search with SQLite FTS5 |
| **Pagination** | Load all records | Virtual scrolling + server pagination |
| **Caching** | None | React Query + IndexedDB cache |
| **Indexing** | Basic Dexie indexes | Composite indexes + query optimization |
| **Transactions** | Individual operations | ACID transactions with rollback |
| **Validation** | Client-side only | Client + Server validation |

#### **3. User Experience Enhancements**

**Current Gaps**:
- ❌ No keyboard shortcuts (POS efficiency)
- ❌ Limited bulk operations
- ❌ No customizable dashboard
- ❌ No saved filters/views
- ❌ No drag-and-drop
- ❌ No quick actions menu
- ❌ Limited mobile responsiveness

**Recommended Additions**:
```javascript
// Keyboard Shortcuts
F2  - Quick product search
F3  - Customer search
F4  - Hold cart
F5  - Retrieve cart
F9  - Process payment
F12 - Open cash drawer
Ctrl+N - New sale
Ctrl+P - Print receipt
Ctrl+F - Find product
```

#### **4. Reporting & Analytics Upgrade**

**Current**: Basic reports with manual date selection
**Needed**: Enterprise-grade analytics

**Add**:
- 📊 **Dashboard widgets** - Customizable KPIs
- 📈 **Trend analysis** - Sales trends, forecasting
- 🎯 **ABC analysis** - Product classification
- 💰 **Profitability reports** - Gross margin by product/category
- 📅 **Scheduled reports** - Automated email delivery
- 📱 **Mobile reporting** - Manager dashboards
- 🔄 **Comparative analysis** - Period-over-period comparison
- 🏪 **Branch comparison** - Multi-location analytics

#### **5. Inventory Management Advanced Features**

**Add**:
- 📦 **Purchase Orders** - Full procurement workflow
- 📥 **Goods Receiving** - Receive against PO with variance tracking
- 🔄 **Inter-branch Transfers** - Stock movement between locations
- 📊 **Reorder Point Optimization** - AI-based reorder suggestions
- ⚠️ **Dead Stock Analysis** - Identify slow-moving inventory
- 🏷️ **Batch Picking** - Optimize stock selection (FIFO/FEFO/LIFO)
- 📱 **Mobile Stock Take** - Physical inventory via mobile app
- 🔍 **Serial Number Tracking** - For controlled substances

#### **6. Compliance & Regulatory Features**

**Add**:
- 🔒 **Controlled Substance Tracking** - DEA/narcotic log
- 📝 **Electronic Signatures** - For prescriptions
- 🔐 **FDA 21 CFR Part 11** - Electronic records compliance
- 🇪🇺 **GDPR Tools** - Data export, right to deletion
- 📋 **Automated Reporting** - Regulatory submissions
- 🔍 **Recall Management** - Product recall workflow
- 📜 **Document Management** - Store certificates, licenses

---

### 1.4 Competitive Positioning - To Be #1 🏆

#### **Current Competitive Landscape**

**Top Pharmacy Systems**:
1. **McKesson PharmacyRx** - $500-2000/month
2. **PioneerRx** - $399-699/month
3. **Liberty Software RxOne** - $300-800/month
4. **Micro Merchant Systems** - $199-499/month
5. **Your System** - $0-99/month ✨

**Your Competitive Advantages**:
✅ **Lower pricing** - 50-80% cheaper
✅ **Modern UI/UX** - React-based, not legacy desktop
✅ **Offline-first** - Works without internet
✅ **Easy setup** - No complex installation
✅ **Mobile-friendly** - Responsive design

**Your Competitive Disadvantages**:
❌ No purchase orders
❌ No integrations (PBMs, insurance, wholesalers)
❌ No drug interaction checking
❌ No e-prescribing (EPCS)
❌ Limited reporting vs enterprise competitors

#### **Strategic Recommendations to Dominate**

**🎯 Strategy 1: "Best Value" Positioning**

Target: **Small to medium independent pharmacies (1-5 locations)**

**Offer**:
- All essential features at 1/5th the price
- Modern, easy-to-use interface
- Quick onboarding (< 1 day vs weeks)
- Excellent support
- Transparent pricing

**Implementation**:
1. Add purchase orders + goods receiving (close feature gap)
2. Add barcode printing (standard expectation)
3. Add email/SMS notifications (customer engagement)
4. Add payment gateway integration (convenience)
5. Keep pricing at $49-149/month range

**Differentiation**: "Enterprise features at startup prices"

---

**🎯 Strategy 2: "Niche Domination" - Focus on Developing Markets**

Target: **Emerging markets (Africa, Southeast Asia, Latin America)**

**Advantages**:
- Lower price sensitivity to compete with expensive Western solutions
- Offline-first critical (unreliable internet)
- Mobile-friendly (many use tablets)
- Multi-currency support (already have)

**Add**:
- 🌍 Multi-language support (Swahili, Portuguese, Spanish, French)
- 💱 Crypto payment acceptance (for markets with currency instability)
- 📱 USSD integration (for feature phones)
- 🏥 Integration with national health systems
- 📊 WHO reporting compliance

**Pricing**: $15-39/month for developing markets

---

**🎯 Strategy 3: "Feature Parity + Innovation"**

To compete head-to-head with enterprise solutions:

**Must-Have Features (Feature Parity)**:
1. ✅ Purchase Order Management
2. ✅ Goods Receiving
3. ✅ Barcode Label Printing
4. ✅ Drug Interaction Checking (integrate with DrugBank, Lexicomp)
5. ✅ E-Prescribing (EPCS compliance)
6. ✅ Insurance Claims Processing
7. ✅ PBM Integrations (SureScripts, RxHub)
8. ✅ Automated Wholesaler Ordering (McKesson, Cardinal Health APIs)
9. ✅ IVR Integration (automated prescription refills)
10. ✅ Medication Therapy Management (MTM)

**Innovation Features (Differentiation)**:
1. 🤖 **AI-Powered Insights**
   - Demand forecasting
   - Optimal pricing suggestions
   - Fraud detection
   - Anomaly detection in inventory

2. 📱 **Customer Mobile App**
   - Prescription refill requests
   - Medication reminders
   - Delivery tracking
   - Loyalty rewards

3. 🔗 **Open API Platform**
   - Allow third-party integrations
   - Webhook support
   - Developer marketplace

4. 🎮 **Gamification**
   - Staff performance leaderboards
   - Achievement badges
   - Training modules with certifications

5. 🌐 **Telemedicine Integration**
   - Video consultations
   - Online prescription validation
   - Remote pharmacist services

6. 📊 **Real-Time Analytics**
   - Live dashboard
   - Predictive analytics
   - Business intelligence

7. 🔐 **Blockchain for Supply Chain**
   - Drug authentication
   - Counterfeit prevention
   - Transparent tracking

---

### 1.5 Quality Improvements 🎯

#### **Code Quality**

**Recommended Actions**:
1. **Migrate to TypeScript** - Type safety, better IDE support
2. **Add Testing**:
   - Unit tests (Jest + React Testing Library) - Target 80% coverage
   - Integration tests (Playwright)
   - E2E tests for critical workflows
3. **Code Linting** - ESLint with stricter rules
4. **Code Formatting** - Prettier with auto-format
5. **Component Documentation** - Storybook for UI components
6. **API Documentation** - OpenAPI/Swagger for backend APIs

#### **Performance Optimization**

**Current Issues**:
- Large bundle size (no code splitting)
- No image optimization
- No lazy loading
- Unoptimized re-renders

**Solutions**:
```javascript
// 1. Code Splitting
const POS = lazy(() => import('./pages/POS'))
const Reports = lazy(() => import('./pages/Reports'))

// 2. Memoization
const ProductList = memo(({ products }) => {
  return products.map(product => <ProductCard key={product.id} {...product} />)
})

// 3. Virtual Lists for large datasets
import { FixedSizeList } from 'react-window'

// 4. Debounced Search
const debouncedSearch = useMemo(
  () => debounce((query) => searchProducts(query), 300),
  []
)

// 5. IndexedDB query optimization
await db.products
  .where('category_id').equals(categoryId)
  .and(p => p.quantity > 0)
  .limit(50)
  .toArray()
```

#### **Security Hardening**

**Critical Security Issues**:
1. ⚠️ Passwords hashed client-side only
2. ⚠️ No SQL injection protection (move to server)
3. ⚠️ XSS vulnerabilities in dynamic content
4. ⚠️ No CSRF protection
5. ⚠️ No rate limiting
6. ⚠️ Sensitive data in localStorage
7. ⚠️ No content security policy

**Solutions**:
```javascript
// 1. Move authentication to backend
POST /api/auth/login
{
  "username": "admin",
  "password": "hashed_on_server"
}

// 2. Use httpOnly cookies for session tokens
Set-Cookie: session_token=xxx; HttpOnly; Secure; SameSite=Strict

// 3. Implement CSP headers
Content-Security-Policy: default-src 'self'; script-src 'self'

// 4. Sanitize all user inputs
import DOMPurify from 'dompurify'
const clean = DOMPurify.sanitize(userInput)

// 5. Encrypt sensitive data in SQLite
const sqlcipher = require('@journeyapps/sqlcipher')
db.run("PRAGMA key = 'encryption_key'")

// 6. Implement rate limiting
const rateLimit = require('express-rate-limit')
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100
})
```

---

## Part 2: License Management for Desktop App Transition

### 2.1 Current License Implementation Analysis 🔍

#### **Current Architecture**

**Location**: `/home/user/pharmacy-pms/src/services/license.js`

**How It Works Now**:
```javascript
// License key generation (CLIENT-SIDE - MAJOR FLAW)
function generateLicenseKey(tier, duration = 365) {
  const tierPrefixes = { basic: 'B', standard: 'S', professional: 'P', enterprise: 'E' }
  const prefix = tierPrefixes[tier]

  // Generate random segments
  const seg1 = generateSegment()
  const seg2 = generateSegment()
  const seg3 = generateSegment()

  // Checksum calculation
  const checksum = calculateChecksum(prefix + seg1 + seg2 + seg3)

  return `${prefix}-${seg1}-${seg2}-${seg3}-${checksum}`
}
```

**Current License Storage**:
```javascript
// Stored in IndexedDB (licenses table)
{
  id: '...',
  license_key: 'S-XXXX-XXXX-XXXX-XXXX',
  tier: 'standard',
  activated_at: '2025-12-25',
  expires_at: '2026-12-25',
  status: 'active',
  organization_id: '...'
}
```

**Feature Gating**:
```javascript
// features.js - Tier-based feature enablement
export const TIER_FEATURES = {
  basic: ['pos', 'products', 'inventory', 'reports'],
  standard: ['customers', 'prescriptions', 'suppliers', 'barcode'],
  professional: ['advanced_reports', 'audit_logs'],
  enterprise: ['all']
}

// Check if feature is available
const license = await getCurrentLicense()
const tier = license?.tier || 'basic'
if (!TIER_FEATURES[tier].includes('customers')) {
  throw new Error('Upgrade to Standard to access customers')
}
```

---

### 2.2 Critical Flaws in Current System ⚠️

| Issue | Severity | Impact | Exploitability |
|-------|----------|--------|----------------|
| **License generation on client** | 🔴 Critical | Anyone can generate valid keys | Trivial |
| **No server validation** | 🔴 Critical | Keys cannot be revoked | Easy |
| **Browser storage** | 🔴 Critical | Keys can be copied/shared | Trivial |
| **No hardware binding** | 🔴 Critical | One key = unlimited installs | Trivial |
| **Simple checksum** | 🟡 High | Easy to reverse-engineer | Moderate |
| **No online activation** | 🟡 High | Cannot track usage | N/A |
| **Client-side feature gating** | 🔴 Critical | Can be bypassed in browser devtools | Trivial |

**Proof of Concept - How to Bypass**:
```javascript
// Open browser console on any page:
localStorage.setItem('license', JSON.stringify({
  tier: 'enterprise',
  status: 'active',
  expires_at: '2099-12-31'
}))

// Refresh page - now have Enterprise features
```

---

### 2.3 Recommended Desktop License Architecture 🏗️

#### **Industry-Standard Approach**

```
┌──────────────────────────────────────────────────────────────┐
│                    DESKTOP APPLICATION                        │
│                                                               │
│  ┌────────────────────────────────────────────────────────┐  │
│  │             Frontend (React)                           │  │
│  │  - Shows license status                                │  │
│  │  - Prompts for activation                              │  │
│  │  - Displays tier limits                                │  │
│  └────────────────┬───────────────────────────────────────┘  │
│                   │                                           │
│  ┌────────────────▼───────────────────────────────────────┐  │
│  │        Local API Layer (Node.js/Express)               │  │
│  │                                                         │  │
│  │  License Manager Module:                               │  │
│  │  ├─ validateLicense()                                  │  │
│  │  ├─ checkFeatureAccess()                               │  │
│  │  ├─ enforceUserLimit()                                 │  │
│  │  ├─ enforceProductLimit()                              │  │
│  │  └─ periodicValidation() (every 24h)                   │  │
│  └────────────────┬───────────────────────────────────────┘  │
│                   │                                           │
│  ┌────────────────▼───────────────────────────────────────┐  │
│  │     Encrypted SQLite Database                          │  │
│  │  ┌──────────────────────────────────────────────────┐  │  │
│  │  │  licenses_table (encrypted):                     │  │  │
│  │  │  - license_key (encrypted)                       │  │  │
│  │  │  - hardware_fingerprint                          │  │  │
│  │  │  - activation_token                              │  │  │
│  │  │  - tier                                           │  │  │
│  │  │  - expires_at                                     │  │  │
│  │  │  - last_validated_at                             │  │  │
│  │  └──────────────────────────────────────────────────┘  │  │
│  └────────────────────────────────────────────────────────┘  │
└───────────────────────┬──────────────────────────────────────┘
                        │
                        │ HTTPS (TLS 1.3)
                        │
                        ▼
┌──────────────────────────────────────────────────────────────┐
│               CLOUD LICENSE SERVER (Backend)                  │
│                                                               │
│  Endpoints:                                                   │
│  ├─ POST /api/v1/licenses/activate                           │
│  ├─ POST /api/v1/licenses/validate                           │
│  ├─ POST /api/v1/licenses/deactivate                         │
│  ├─ GET  /api/v1/licenses/status                             │
│  └─ POST /api/v1/licenses/heartbeat                          │
│                                                               │
│  Database:                                                    │
│  ├─ license_keys (master list)                               │
│  ├─ activations (device tracking)                            │
│  ├─ validation_logs (audit trail)                            │
│  └─ customers (CRM integration)                              │
└──────────────────────────────────────────────────────────────┘
```

---

### 2.4 Recommended License System Components

#### **Component 1: License Key Format (Server-Generated)**

```javascript
// Server-side only (Node.js backend)
const crypto = require('crypto')

class LicenseKeyGenerator {
  constructor(privateKey) {
    this.privateKey = privateKey // RSA private key, never shared
  }

  generateKey(customerId, tier, expiryDate) {
    const payload = {
      customer_id: customerId,
      tier: tier, // basic, standard, professional, enterprise
      issued_at: Date.now(),
      expires_at: expiryDate,
      version: 1,
      max_activations: this.getMaxActivations(tier) // 1, 3, 10, unlimited
    }

    // Encode payload
    const payloadBase64 = Buffer.from(JSON.stringify(payload)).toString('base64')

    // Sign with RSA private key
    const signature = crypto
      .createSign('RSA-SHA256')
      .update(payloadBase64)
      .sign(this.privateKey, 'base64')

    // Format: TIER-VERSION-PAYLOAD-SIGNATURE
    const tier_prefix = tier[0].toUpperCase()
    return `${tier_prefix}1-${payloadBase64}-${signature}`
  }

  getMaxActivations(tier) {
    return {
      basic: 1,
      standard: 3,
      professional: 10,
      enterprise: 999999
    }[tier]
  }
}

// Example generated key:
// S1-eyJjdXN0b21lcl9pZCI6IjEyMyIsInRpZXIiOiJzdGFuZGFyZCJ9-aGFzaGVkX3NpZ25hdHVyZQ==
```

#### **Component 2: Hardware Fingerprinting (Desktop App)**

```javascript
// In Electron main process
const os = require('os')
const crypto = require('crypto')
const { machineIdSync } = require('node-machine-id')

class HardwareFingerprint {
  static generate() {
    const machineId = machineIdSync() // Unique to machine
    const cpuModel = os.cpus()[0].model
    const totalMemory = os.totalmem()
    const platform = os.platform()
    const hostname = os.hostname()

    // Create fingerprint from hardware characteristics
    const fingerprintData = {
      machine_id: machineId,
      cpu: cpuModel,
      memory: totalMemory,
      platform: platform,
      hostname: hostname
    }

    // Hash for privacy
    const fingerprint = crypto
      .createHash('sha256')
      .update(JSON.stringify(fingerprintData))
      .digest('hex')

    return fingerprint
  }

  static verify(stored) {
    const current = this.generate()
    return current === stored // Exact match required
  }
}

// Usage:
const fingerprint = HardwareFingerprint.generate()
// Store in encrypted SQLite database
// Send to server during activation
```

#### **Component 3: License Activation Flow**

```javascript
// Desktop app - Activation request
class LicenseActivation {
  static async activate(licenseKey) {
    try {
      // 1. Generate hardware fingerprint
      const fingerprint = HardwareFingerprint.generate()

      // 2. Get system info
      const systemInfo = {
        os: os.platform(),
        os_version: os.release(),
        app_version: app.getVersion(),
        hostname: os.hostname()
      }

      // 3. Send activation request to server
      const response = await fetch('https://license.nesisoft.com/api/v1/licenses/activate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-App-Version': app.getVersion()
        },
        body: JSON.stringify({
          license_key: licenseKey,
          hardware_fingerprint: fingerprint,
          system_info: systemInfo
        })
      })

      if (!response.ok) {
        const error = await response.json()
        throw new Error(error.message)
      }

      const activation = await response.json()

      // 4. Store activation token in encrypted SQLite
      await this.storeActivation(activation)

      // 5. Apply tier features
      await this.applyTierSettings(activation.tier)

      return {
        success: true,
        tier: activation.tier,
        expires_at: activation.expires_at
      }

    } catch (error) {
      return {
        success: false,
        error: error.message
      }
    }
  }

  static async storeActivation(activation) {
    const db = await getDatabase()

    // Encrypt sensitive data before storage
    const encryptedToken = encrypt(activation.activation_token)
    const encryptedKey = encrypt(activation.license_key)

    await db.run(`
      INSERT INTO licenses (
        license_key_encrypted,
        activation_token_encrypted,
        hardware_fingerprint,
        tier,
        activated_at,
        expires_at,
        last_validated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [
      encryptedKey,
      encryptedToken,
      activation.hardware_fingerprint,
      activation.tier,
      new Date().toISOString(),
      activation.expires_at,
      new Date().toISOString()
    ])
  }
}
```

#### **Component 4: Server-Side Activation Endpoint**

```javascript
// Backend API (Express.js)
const express = require('express')
const router = express.Router()
const { verifyLicenseKey, trackActivation } = require('../services/licenseService')

router.post('/licenses/activate', async (req, res) => {
  const { license_key, hardware_fingerprint, system_info } = req.body

  try {
    // 1. Verify license key signature (RSA public key)
    const licenseData = verifyLicenseKey(license_key)

    if (!licenseData.valid) {
      return res.status(400).json({ error: 'Invalid license key' })
    }

    // 2. Check if expired
    if (new Date(licenseData.expires_at) < new Date()) {
      return res.status(400).json({ error: 'License expired' })
    }

    // 3. Check activation limit
    const activationCount = await db.activations.count({
      where: { license_key: license_key, status: 'active' }
    })

    if (activationCount >= licenseData.max_activations) {
      return res.status(400).json({
        error: `Maximum activations (${licenseData.max_activations}) reached`
      })
    }

    // 4. Check for existing activation on this hardware
    const existing = await db.activations.findOne({
      where: {
        license_key: license_key,
        hardware_fingerprint: hardware_fingerprint
      }
    })

    if (existing) {
      // Already activated on this device - return existing activation
      return res.json({
        activation_token: existing.activation_token,
        tier: licenseData.tier,
        expires_at: licenseData.expires_at,
        message: 'Already activated on this device'
      })
    }

    // 5. Create new activation
    const activationToken = crypto.randomBytes(32).toString('hex')

    await db.activations.create({
      license_key: license_key,
      activation_token: activationToken,
      hardware_fingerprint: hardware_fingerprint,
      system_info: JSON.stringify(system_info),
      activated_at: new Date(),
      status: 'active'
    })

    // 6. Log activation for analytics
    await trackActivation(license_key, system_info)

    return res.json({
      activation_token: activationToken,
      tier: licenseData.tier,
      expires_at: licenseData.expires_at,
      features: getTierFeatures(licenseData.tier)
    })

  } catch (error) {
    console.error('Activation error:', error)
    return res.status(500).json({ error: 'Activation failed' })
  }
})

module.exports = router
```

#### **Component 5: Offline Grace Period**

```javascript
// Desktop app - Handles offline scenarios
class OfflineLicenseValidator {
  static GRACE_PERIOD_DAYS = 30

  static async validate() {
    const db = await getDatabase()
    const license = await db.get('SELECT * FROM licenses WHERE status = "active" LIMIT 1')

    if (!license) {
      return { valid: false, reason: 'no_license' }
    }

    // Check if expired
    if (new Date(license.expires_at) < new Date()) {
      return { valid: false, reason: 'expired' }
    }

    // Check hardware fingerprint
    const currentFingerprint = HardwareFingerprint.generate()
    if (license.hardware_fingerprint !== currentFingerprint) {
      return { valid: false, reason: 'hardware_mismatch' }
    }

    // Check last validation time (grace period)
    const lastValidated = new Date(license.last_validated_at)
    const daysSinceValidation = (Date.now() - lastValidated.getTime()) / (1000 * 60 * 60 * 24)

    if (daysSinceValidation > this.GRACE_PERIOD_DAYS) {
      return {
        valid: false,
        reason: 'validation_required',
        message: 'Please connect to the internet to validate your license'
      }
    }

    return {
      valid: true,
      tier: license.tier,
      expires_at: license.expires_at,
      days_until_validation: this.GRACE_PERIOD_DAYS - daysSinceValidation
    }
  }

  static async updateValidationTime() {
    const db = await getDatabase()
    await db.run(
      'UPDATE licenses SET last_validated_at = ? WHERE status = "active"',
      [new Date().toISOString()]
    )
  }
}
```

#### **Component 6: Feature Enforcement (Server-Side in Desktop App)**

```javascript
// Desktop API layer - Enforce limits BEFORE executing operations
class LicenseEnforcer {
  static async checkFeatureAccess(feature) {
    const license = await this.getCurrentLicense()
    const tier = license?.tier || 'basic'

    const TIER_FEATURES = {
      basic: ['pos', 'products', 'inventory', 'basic_reports', 'stock_adjustments', 'notifications'],
      standard: ['customers', 'prescriptions', 'suppliers', 'barcode', 'cart_holding', 'cash_reconciliation', 'alerts'],
      professional: ['advanced_reports', 'audit_logs', 'multi_branch'],
      enterprise: ['all']
    }

    // Enterprise has access to everything
    if (tier === 'enterprise') return true

    // Check if feature is in tier's allowed features
    const allowedFeatures = TIER_FEATURES[tier] || []

    // Professional+ gets standard features
    if (tier === 'professional') {
      allowedFeatures.push(...TIER_FEATURES.standard)
    }

    // Standard+ gets basic features
    if (tier === 'standard' || tier === 'professional') {
      allowedFeatures.push(...TIER_FEATURES.basic)
    }

    return allowedFeatures.includes(feature)
  }

  static async checkUserLimit() {
    const license = await this.getCurrentLicense()
    const tier = license?.tier || 'basic'

    const USER_LIMITS = {
      basic: 1,
      standard: 3,
      professional: 10,
      enterprise: 999999
    }

    const currentUsers = await db.users.count({ where: { status: 'active' } })
    const limit = USER_LIMITS[tier]

    if (currentUsers >= limit) {
      throw new Error(`User limit reached (${limit}). Upgrade to add more users.`)
    }
  }

  static async checkProductLimit() {
    const license = await this.getCurrentLicense()
    const tier = license?.tier || 'basic'

    const PRODUCT_LIMITS = {
      basic: 500,
      standard: 5000,
      professional: 999999,
      enterprise: 999999
    }

    const currentProducts = await db.products.count()
    const limit = PRODUCT_LIMITS[tier]

    if (currentProducts >= limit) {
      throw new Error(`Product limit reached (${limit}). Upgrade to add more products.`)
    }
  }

  static async checkBranchLimit() {
    const license = await this.getCurrentLicense()
    const tier = license?.tier || 'basic'

    const BRANCH_LIMITS = {
      basic: 1,
      standard: 1,
      professional: 3,
      enterprise: 999999
    }

    const currentBranches = await db.branches.count()
    const limit = BRANCH_LIMITS[tier]

    if (currentBranches >= limit) {
      throw new Error(`Branch limit reached (${limit}). Upgrade to add more branches.`)
    }
  }
}

// Usage in API endpoints:
app.post('/api/users', async (req, res) => {
  // Check license before creating user
  await LicenseEnforcer.checkUserLimit()

  // Proceed with user creation
  const user = await createUser(req.body)
  res.json(user)
})

app.post('/api/products', async (req, res) => {
  // Check product limit
  await LicenseEnforcer.checkProductLimit()

  const product = await createProduct(req.body)
  res.json(product)
})

app.get('/api/audit-logs', async (req, res) => {
  // Check feature access
  const hasAccess = await LicenseEnforcer.checkFeatureAccess('audit_logs')

  if (!hasAccess) {
    return res.status(403).json({
      error: 'Upgrade to Professional to access audit logs'
    })
  }

  const logs = await getAuditLogs()
  res.json(logs)
})
```

---

### 2.5 Recommended Improvements to License System

#### **Immediate Improvements (Quick Wins)**

| Improvement | Impact | Effort | Priority |
|-------------|--------|--------|----------|
| Move key generation to server | 🔴 Prevents piracy | Medium | Critical |
| Add hardware fingerprinting | 🔴 Prevents key sharing | Low | Critical |
| Implement activation server | 🔴 Enables validation | High | Critical |
| Encrypt license data in SQLite | 🟡 Prevents tampering | Low | High |
| Add offline grace period (30 days) | 🟢 Better UX | Low | High |
| Server-side feature enforcement | 🔴 Prevents bypass | Medium | Critical |

#### **Advanced Improvements (Long-term)**

1. **Trial Licenses**
```javascript
// Generate 14-day trial automatically
POST /api/trials/start
{
  "email": "user@example.com"
}

Response:
{
  "trial_key": "T-XXXX-XXXX-XXXX",
  "tier": "professional", // Full features
  "expires_at": "2025-01-08", // 14 days
  "can_convert": true
}
```

2. **License Transfer**
```javascript
// Allow customers to move license to new computer
POST /api/licenses/transfer
{
  "license_key": "S-XXXX-XXXX-XXXX",
  "old_fingerprint": "abc123",
  "new_fingerprint": "def456"
}

// Deactivate old, activate new
```

3. **Floating Licenses (Enterprise)**
```javascript
// Check out license from pool
POST /api/licenses/checkout
{
  "license_pool_id": "pool_123",
  "hardware_fingerprint": "abc123"
}

// Check in when done
POST /api/licenses/checkin
{
  "session_id": "session_456"
}
```

4. **Usage Analytics**
```javascript
// Track feature usage to inform pricing
{
  "license_key": "S-XXXX-XXXX-XXXX",
  "feature": "prescriptions",
  "usage_count": 150,
  "last_used": "2025-12-25"
}

// Suggest upsell: "You're using prescriptions heavily. Upgrade to Professional for unlimited!"
```

5. **License Server Health Check**
```javascript
// Desktop app pings server every 24h
setInterval(async () => {
  try {
    const response = await fetch('https://license.nesisoft.com/api/v1/licenses/heartbeat', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${activationToken}`
      },
      body: JSON.stringify({
        hardware_fingerprint: HardwareFingerprint.generate(),
        app_version: app.getVersion(),
        uptime: process.uptime(),
        feature_usage: getFeatureUsageStats()
      })
    })

    if (response.ok) {
      await OfflineLicenseValidator.updateValidationTime()
    } else {
      console.warn('License validation failed')
    }
  } catch (error) {
    // Offline - grace period still applies
    console.log('Offline - using grace period')
  }
}, 24 * 60 * 60 * 1000) // Every 24 hours
```

---

### 2.6 Basic Tier Strategy for Unlicensed Users

**Recommended Approach**: "Generous Free Tier + Upgrade Prompts"

```javascript
// Default behavior when no license
class FreeTierHandler {
  static async initialize() {
    const license = await LicenseEnforcer.getCurrentLicense()

    if (!license) {
      // Automatically activate Basic tier
      await this.activateBasicTier()
    }
  }

  static async activateBasicTier() {
    const db = await getDatabase()

    // Create permanent basic license (no expiry)
    await db.run(`
      INSERT INTO licenses (
        tier,
        status,
        activated_at,
        expires_at,
        is_free_tier
      ) VALUES (?, ?, ?, ?, ?)
    `, [
      'basic',
      'active',
      new Date().toISOString(),
      null, // No expiry for free tier
      1
    ])

    // Apply basic tier settings
    await this.applyBasicSettings()
  }

  static async applyBasicSettings() {
    // Enable only basic features
    await updateSystemSettings({
      'features.pos': true,
      'features.products': true,
      'features.inventory': true,
      'features.basic_reports': true,
      'features.customers': false, // Locked
      'features.prescriptions': false, // Locked
      'features.advanced_reports': false, // Locked
      'features.audit_logs': false // Locked
    })

    // Set limits
    await updateSystemSettings({
      'limits.users': 1,
      'limits.products': 500,
      'limits.branches': 1
    })
  }
}

// When user tries to access locked feature:
app.get('/api/customers', async (req, res) => {
  const hasAccess = await LicenseEnforcer.checkFeatureAccess('customers')

  if (!hasAccess) {
    return res.status(402).json({
      error: 'Feature locked',
      message: 'Customer management is available in Standard tier and above',
      upgrade_url: 'https://nesisoft.com/upgrade',
      current_tier: 'basic',
      required_tier: 'standard',
      pricing: {
        standard: {
          price: '$49.99/month',
          features: ['3 users', '5,000 products', 'Customer management', 'Prescriptions', 'Suppliers']
        }
      }
    })
  }

  // Proceed with customers
})
```

**In-App Upgrade Prompts**:
```javascript
// Show non-intrusive upgrade suggestions
function showUpgradePrompt(feature) {
  return {
    type: 'upgrade_prompt',
    title: 'Unlock Customer Management',
    message: 'Manage customer profiles, purchase history, and loyalty programs',
    cta: 'Upgrade to Standard - $49.99/month',
    benefits: [
      '3 user accounts',
      '5,000 products',
      'Customer database',
      'Prescription management',
      'Supplier management',
      'Barcode scanning',
      'Cart holding',
      'Cash reconciliation'
    ],
    trial_available: true,
    trial_cta: 'Start 14-day free trial'
  }
}
```

---

### 2.7 License System Quality Assessment

**Current Implementation Score**: **3/10** ⚠️

| Criteria | Score | Notes |
|----------|-------|-------|
| **Security** | 1/10 | Client-side generation, no encryption |
| **Enforcement** | 2/10 | Client-side only, easily bypassed |
| **Scalability** | 5/10 | Tier structure is good |
| **User Experience** | 7/10 | Simple activation flow |
| **Flexibility** | 6/10 | 4 tiers with feature gating |
| **Analytics** | 0/10 | No usage tracking |
| **Support** | 3/10 | No license recovery, transfer |

**Recommended Implementation Score**: **9/10** ✅

| Criteria | Score | Improvement |
|----------|-------|-------------|
| **Security** | 9/10 | Server-generated keys with RSA signatures |
| **Enforcement** | 10/10 | Server-side validation + hardware binding |
| **Scalability** | 9/10 | Database-backed license management |
| **User Experience** | 9/10 | Offline grace period + auto-activation |
| **Flexibility** | 10/10 | Trial, transfer, floating licenses |
| **Analytics** | 9/10 | Usage tracking + feature analytics |
| **Support** | 10/10 | Self-service license management portal |

---

## Part 3: SQLite Implementation Strategy with API Layer

### 3.1 Why SQLite for Desktop Pharmacy System? ✅

**Advantages for Your Use Case**:

| Feature | Benefit for Pharmacy PMS |
|---------|-------------------------|
| **Serverless** | No database server to install/maintain |
| **Embedded** | Runs in-process with app |
| **Single file** | Easy backup (copy one .db file) |
| **ACID compliant** | Transaction safety for sales/inventory |
| **Fast** | Faster than client-server for local operations |
| **Reliable** | Used by Apple, Google, Microsoft in production |
| **Cross-platform** | Works on Windows, Mac, Linux |
| **Encryption** | SQLCipher for encrypted database |
| **Small footprint** | ~600KB library |
| **Zero configuration** | No setup required |

**Real-World Examples**:
- **Apple**: Uses SQLite for iOS (Photos, Messages, Safari)
- **Google**: Uses SQLite for Android, Chrome
- **Microsoft**: Uses SQLite for Windows 10
- **Airbus**: Uses SQLite in A350 aircraft
- **WhatsApp**: Uses SQLite for local message storage

**Perfect For**:
✅ Desktop applications (your use case)
✅ Mobile apps
✅ Edge computing
✅ Embedded systems
✅ Offline-first applications

**Not Suitable For**:
❌ High-concurrency web applications (use PostgreSQL)
❌ Multi-server deployments (use MySQL, PostgreSQL)
❌ Large datasets (>1TB) (use PostgreSQL, MySQL)

**For your pharmacy system**: **SQLite is an EXCELLENT choice** ✅

---

### 3.2 Recommended Architecture: Electron + SQLite + Express API

```
┌─────────────────────────────────────────────────────────────────┐
│                    ELECTRON DESKTOP APP                          │
│                                                                  │
│  ┌────────────────────────────────────────────────────────────┐ │
│  │              RENDERER PROCESS (React)                      │ │
│  │                                                            │ │
│  │  Your existing React app (unchanged)                      │ │
│  │  - Components                                             │ │
│  │  - Pages                                                  │ │
│  │  - Zustand stores                                         │ │
│  │  - React Query                                            │ │
│  │                                                            │ │
│  └────────────────┬───────────────────────────────────────────┘ │
│                   │                                              │
│                   │ IPC (Inter-Process Communication)            │
│                   │ OR HTTP to localhost                         │
│                   │                                              │
│  ┌────────────────▼───────────────────────────────────────────┐ │
│  │               MAIN PROCESS (Node.js)                       │ │
│  │                                                            │ │
│  │  ┌──────────────────────────────────────────────────────┐ │ │
│  │  │        Express API Server (localhost:3001)           │ │ │
│  │  │                                                      │ │ │
│  │  │  Routes:                                             │ │ │
│  │  │  ├─ /api/products/*                                  │ │ │
│  │  │  ├─ /api/sales/*                                     │ │ │
│  │  │  ├─ /api/inventory/*                                 │ │ │
│  │  │  ├─ /api/customers/*                                 │ │ │
│  │  │  ├─ /api/prescriptions/*                             │ │ │
│  │  │  ├─ /api/reports/*                                   │ │ │
│  │  │  └─ /api/auth/*                                      │ │ │
│  │  │                                                      │ │ │
│  │  │  Middleware:                                         │ │ │
│  │  │  ├─ Authentication (JWT)                             │ │ │
│  │  │  ├─ Authorization (RBAC)                             │ │ │
│  │  │  ├─ License validation                               │ │ │
│  │  │  ├─ Request validation (Zod)                         │ │ │
│  │  │  ├─ Error handling                                   │ │ │
│  │  │  └─ Audit logging                                    │ │ │
│  │  └──────────────┬───────────────────────────────────────┘ │ │
│  │                 │                                          │ │
│  │  ┌──────────────▼───────────────────────────────────────┐ │ │
│  │  │           Business Logic Layer                       │ │ │
│  │  │                                                      │ │ │
│  │  │  Services:                                           │ │ │
│  │  │  ├─ ProductService                                   │ │ │
│  │  │  ├─ SalesService                                     │ │ │
│  │  │  ├─ InventoryService                                 │ │ │
│  │  │  ├─ LicenseService                                   │ │ │
│  │  │  ├─ AuthService                                      │ │ │
│  │  │  └─ ReportService                                    │ │ │
│  │  └──────────────┬───────────────────────────────────────┘ │ │
│  │                 │                                          │ │
│  │  ┌──────────────▼───────────────────────────────────────┐ │ │
│  │  │           Data Access Layer (Repository)             │ │ │
│  │  │                                                      │ │ │
│  │  │  ├─ ProductRepository                                │ │ │
│  │  │  ├─ SalesRepository                                  │ │ │
│  │  │  ├─ InventoryRepository                              │ │ │
│  │  │  └─ ...                                              │ │ │
│  │  └──────────────┬───────────────────────────────────────┘ │ │
│  │                 │                                          │ │
│  │  ┌──────────────▼───────────────────────────────────────┐ │ │
│  │  │       SQLite Database (better-sqlite3)               │ │ │
│  │  │                                                      │ │ │
│  │  │  File: ~/AppData/pharmacy.db (Windows)              │ │ │
│  │  │        ~/Library/pharmacy.db (Mac)                  │ │ │
│  │  │        ~/.local/share/pharmacy.db (Linux)           │ │ │
│  │  │                                                      │ │ │
│  │  │  Encryption: SQLCipher (AES-256)                    │ │ │
│  │  │  Backups: Automatic + Manual                        │ │ │
│  │  │  Size limit: None (practical limit ~280TB)          │ │ │
│  │  └──────────────────────────────────────────────────────┘ │ │
│  └────────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────┘
```

---

### 3.3 Implementation Approach

#### **Option 1: Full Rewrite (Recommended for Production)**

**Tech Stack**:
- **Desktop Framework**: Electron or Tauri (Tauri is lighter)
- **Frontend**: Keep existing React app
- **Backend**: Express.js in Electron main process
- **Database**: better-sqlite3 (fastest) with SQLCipher
- **ORM**: Drizzle ORM or Prisma (type-safe)
- **Validation**: Zod
- **Testing**: Vitest + Playwright

**Project Structure**:
```
pharmacy-pms-desktop/
├── electron/                    # Electron main process
│   ├── main.js                  # Electron entry point
│   ├── preload.js              # IPC bridge
│   └── api/                    # Express API server
│       ├── server.js           # API server setup
│       ├── routes/             # API routes
│       ├── services/           # Business logic
│       ├── repositories/       # Data access
│       ├── middleware/         # Auth, validation, etc.
│       └── database/
│           ├── schema.sql      # Database schema
│           ├── migrations/     # Schema migrations
│           └── seeds/          # Initial data
├── src/                        # React frontend (existing)
│   ├── components/
│   ├── pages/
│   ├── hooks/
│   ├── services/               # API client (fetch/axios)
│   └── ...
├── tests/
│   ├── unit/
│   ├── integration/
│   └── e2e/
├── package.json
└── electron-builder.yml        # Build configuration
```

#### **Option 2: Gradual Migration (Lower Risk)**

1. **Phase 1**: Keep web app, add Electron wrapper
2. **Phase 2**: Add Express API layer (still using IndexedDB)
3. **Phase 3**: Migrate from IndexedDB to SQLite table by table
4. **Phase 4**: Add encryption and licensing
5. **Phase 5**: Add offline sync and cloud backup

---

### 3.4 Database Schema Migration (IndexedDB → SQLite)

Your current IndexedDB schema translates almost 1:1 to SQLite:

```sql
-- SQLite schema (pharmacy.db)

-- 1. Organizations
CREATE TABLE organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT,
  phone TEXT,
  email TEXT,
  license_number TEXT,
  logo_url TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2. Branches
CREATE TABLE branches (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  address TEXT,
  phone TEXT,
  is_main INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_branches_org ON branches(organization_id);

-- 3. Users
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  role TEXT NOT NULL CHECK(role IN ('admin', 'pharmacist', 'technician', 'cashier')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive', 'suspended')),
  force_password_change INTEGER DEFAULT 0,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_users_org ON users(organization_id);
CREATE INDEX idx_users_username ON users(username);

-- 4. Sessions
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_sessions_token ON sessions(token);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- 5. Product Categories
CREATE TABLE product_categories (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  description TEXT,
  parent_id TEXT REFERENCES product_categories(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_categories_org ON product_categories(organization_id);

-- 6. Products
CREATE TABLE products (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  description TEXT,
  category_id TEXT REFERENCES product_categories(id),
  sku TEXT,
  barcode TEXT,
  unit_of_measure TEXT,
  cost_price REAL NOT NULL,
  selling_price REAL NOT NULL,
  reorder_level INTEGER DEFAULT 0,
  is_prescription_required INTEGER DEFAULT 0,
  is_controlled_substance INTEGER DEFAULT 0,
  status TEXT DEFAULT 'active' CHECK(status IN ('active', 'inactive', 'discontinued')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
);

CREATE INDEX idx_products_org ON products(organization_id);
CREATE INDEX idx_products_category ON products(category_id);
CREATE INDEX idx_products_barcode ON products(barcode);
CREATE INDEX idx_products_sku ON products(sku);
CREATE INDEX idx_products_name ON products(name);

-- Full-text search for products
CREATE VIRTUAL TABLE products_fts USING fts5(
  name,
  description,
  sku,
  barcode,
  content=products
);

-- 7. Product Barcodes (multiple barcodes per product)
CREATE TABLE product_barcodes (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  barcode TEXT NOT NULL UNIQUE,
  is_primary INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_barcodes_product ON product_barcodes(product_id);
CREATE INDEX idx_barcodes_code ON product_barcodes(barcode);

-- 8. Inventory
CREATE TABLE inventory (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  batch_number TEXT,
  expiry_date TEXT,
  quantity INTEGER NOT NULL DEFAULT 0,
  cost_price REAL,
  supplier_id TEXT REFERENCES suppliers(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(product_id, branch_id, batch_number)
);

CREATE INDEX idx_inventory_product ON inventory(product_id);
CREATE INDEX idx_inventory_branch ON inventory(branch_id);
CREATE INDEX idx_inventory_expiry ON inventory(expiry_date);

-- 9. Stock Movements
CREATE TABLE stock_movements (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  inventory_id TEXT REFERENCES inventory(id),
  type TEXT NOT NULL CHECK(type IN ('purchase', 'sale', 'adjustment', 'transfer_in', 'transfer_out', 'return', 'damage', 'expiry')),
  quantity INTEGER NOT NULL,
  cost_price REAL,
  reference_id TEXT,
  reference_type TEXT,
  reason TEXT,
  notes TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_movements_product ON stock_movements(product_id);
CREATE INDEX idx_movements_branch ON stock_movements(branch_id);
CREATE INDEX idx_movements_type ON stock_movements(type);
CREATE INDEX idx_movements_created ON stock_movements(created_at);

-- 10. Customers
CREATE TABLE customers (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  address TEXT,
  date_of_birth TEXT,
  insurance_provider TEXT,
  insurance_number TEXT,
  allergies TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_customers_org ON customers(organization_id);
CREATE INDEX idx_customers_phone ON customers(phone);
CREATE INDEX idx_customers_email ON customers(email);

-- 11. Prescriptions
CREATE TABLE prescriptions (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  prescriber_name TEXT NOT NULL,
  prescriber_license TEXT,
  prescription_number TEXT UNIQUE,
  prescription_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'partial', 'dispensed', 'cancelled')),
  notes TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_prescriptions_customer ON prescriptions(customer_id);
CREATE INDEX idx_prescriptions_status ON prescriptions(status);
CREATE INDEX idx_prescriptions_number ON prescriptions(prescription_number);

-- 12. Prescription Items
CREATE TABLE prescription_items (
  id TEXT PRIMARY KEY,
  prescription_id TEXT NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  quantity_prescribed INTEGER NOT NULL,
  quantity_dispensed INTEGER DEFAULT 0,
  dosage TEXT,
  frequency TEXT,
  duration TEXT,
  instructions TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_prescription_items_prescription ON prescription_items(prescription_id);
CREATE INDEX idx_prescription_items_product ON prescription_items(product_id);

-- 13. Sales
CREATE TABLE sales (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  customer_id TEXT REFERENCES customers(id),
  sale_number TEXT UNIQUE NOT NULL,
  subtotal REAL NOT NULL,
  discount REAL DEFAULT 0,
  tax REAL DEFAULT 0,
  total REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('completed', 'cancelled', 'refunded')),
  notes TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_sales_org ON sales(organization_id);
CREATE INDEX idx_sales_branch ON sales(branch_id);
CREATE INDEX idx_sales_customer ON sales(customer_id);
CREATE INDEX idx_sales_number ON sales(sale_number);
CREATE INDEX idx_sales_created ON sales(created_at);

-- 14. Sale Items
CREATE TABLE sale_items (
  id TEXT PRIMARY KEY,
  sale_id TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  inventory_id TEXT REFERENCES inventory(id),
  batch_number TEXT,
  quantity INTEGER NOT NULL,
  unit_price REAL NOT NULL,
  discount REAL DEFAULT 0,
  subtotal REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);
CREATE INDEX idx_sale_items_product ON sale_items(product_id);

-- 15. Sale Payments
CREATE TABLE sale_payments (
  id TEXT PRIMARY KEY,
  sale_id TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  payment_method TEXT NOT NULL CHECK(payment_method IN ('cash', 'card', 'mobile_money', 'insurance', 'other')),
  amount REAL NOT NULL,
  reference_number TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_payments_sale ON sale_payments(sale_id);

-- 16. Suppliers
CREATE TABLE suppliers (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  contact_person TEXT,
  email TEXT,
  phone TEXT,
  address TEXT,
  payment_terms TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_suppliers_org ON suppliers(organization_id);

-- 17. Audit Logs
CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  user_id TEXT REFERENCES users(id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  changes TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_audit_org ON audit_logs(organization_id);
CREATE INDEX idx_audit_user ON audit_logs(user_id);
CREATE INDEX idx_audit_entity ON audit_logs(entity_type, entity_id);
CREATE INDEX idx_audit_created ON audit_logs(created_at);

-- 18. System Settings
CREATE TABLE system_settings (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  key TEXT NOT NULL,
  value TEXT,
  data_type TEXT DEFAULT 'string',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(organization_id, key)
);

CREATE INDEX idx_settings_org_key ON system_settings(organization_id, key);

-- 19. Licenses
CREATE TABLE licenses (
  id TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id),
  license_key_encrypted TEXT NOT NULL,
  activation_token_encrypted TEXT,
  hardware_fingerprint TEXT NOT NULL,
  tier TEXT NOT NULL CHECK(tier IN ('basic', 'standard', 'professional', 'enterprise')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive', 'expired', 'revoked')),
  activated_at TEXT NOT NULL,
  expires_at TEXT,
  last_validated_at TEXT,
  is_free_tier INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_licenses_org ON licenses(organization_id);
CREATE INDEX idx_licenses_fingerprint ON licenses(hardware_fingerprint);

-- 20. Sync Queue (for future cloud sync)
CREATE TABLE sync_queue (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('create', 'update', 'delete')),
  data TEXT,
  synced INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  synced_at TEXT
);

CREATE INDEX idx_sync_pending ON sync_queue(synced) WHERE synced = 0;

-- 21. Held Carts
CREATE TABLE held_carts (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  cart_name TEXT,
  cart_data TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_carts_branch ON held_carts(branch_id);
CREATE INDEX idx_carts_user ON held_carts(user_id);

-- 22. Returns
CREATE TABLE returns (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  sale_id TEXT REFERENCES sales(id),
  customer_id TEXT REFERENCES customers(id),
  return_number TEXT UNIQUE NOT NULL,
  total_refund REAL NOT NULL,
  reason TEXT,
  restore_inventory INTEGER DEFAULT 1,
  status TEXT DEFAULT 'completed',
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_returns_sale ON returns(sale_id);
CREATE INDEX idx_returns_created ON returns(created_at);

-- 23. Return Items
CREATE TABLE return_items (
  id TEXT PRIMARY KEY,
  return_id TEXT NOT NULL REFERENCES returns(id) ON DELETE CASCADE,
  sale_item_id TEXT REFERENCES sale_items(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL,
  unit_price REAL NOT NULL,
  refund_amount REAL NOT NULL,
  batch_number TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_return_items_return ON return_items(return_id);

-- 24. User Permissions
CREATE TABLE user_permissions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission_key TEXT NOT NULL,
  granted INTEGER DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, permission_key)
);

CREATE INDEX idx_permissions_user ON user_permissions(user_id);

-- 25. Cash Sessions
CREATE TABLE cash_sessions (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  opening_balance REAL NOT NULL,
  closing_balance REAL,
  expected_balance REAL,
  variance REAL,
  variance_status TEXT CHECK(variance_status IN ('acceptable', 'warning', 'critical')),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'closed')),
  opened_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT,
  notes TEXT
);

CREATE INDEX idx_cash_sessions_branch ON cash_sessions(branch_id);
CREATE INDEX idx_cash_sessions_user ON cash_sessions(user_id);
CREATE INDEX idx_cash_sessions_status ON cash_sessions(status);

-- 26. Notifications
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  user_id TEXT REFERENCES users(id),
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  data TEXT,
  is_read INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_notifications_user ON notifications(user_id);
CREATE INDEX idx_notifications_read ON notifications(is_read);

-- Triggers for updated_at timestamps
CREATE TRIGGER update_organizations_timestamp
AFTER UPDATE ON organizations
BEGIN
  UPDATE organizations SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER update_users_timestamp
AFTER UPDATE ON users
BEGIN
  UPDATE users SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- ... (similar triggers for other tables)

-- Views for common queries
CREATE VIEW v_product_stock AS
SELECT
  p.id as product_id,
  p.name,
  p.sku,
  p.barcode,
  b.id as branch_id,
  b.name as branch_name,
  COALESCE(SUM(i.quantity), 0) as total_quantity,
  MIN(i.expiry_date) as nearest_expiry,
  p.reorder_level,
  CASE
    WHEN COALESCE(SUM(i.quantity), 0) = 0 THEN 'out_of_stock'
    WHEN COALESCE(SUM(i.quantity), 0) <= p.reorder_level THEN 'low_stock'
    ELSE 'in_stock'
  END as stock_status
FROM products p
CROSS JOIN branches b
LEFT JOIN inventory i ON p.id = i.product_id AND b.id = i.branch_id
WHERE p.deleted_at IS NULL
GROUP BY p.id, b.id;

CREATE VIEW v_sales_summary AS
SELECT
  DATE(s.created_at) as sale_date,
  s.branch_id,
  COUNT(s.id) as total_sales,
  SUM(s.subtotal) as subtotal,
  SUM(s.discount) as total_discount,
  SUM(s.tax) as total_tax,
  SUM(s.total) as total_revenue,
  SUM(si.quantity * (si.unit_price - COALESCE(p.cost_price, 0))) as gross_profit
FROM sales s
JOIN sale_items si ON s.id = si.sale_id
LEFT JOIN products p ON si.product_id = p.id
WHERE s.status = 'completed'
GROUP BY DATE(s.created_at), s.branch_id;
```

---

### 3.5 API Layer Implementation

**Using better-sqlite3 (Synchronous, Fastest)**:

```javascript
// electron/api/database/connection.js
const Database = require('better-sqlite3')
const path = require('path')
const { app } = require('electron')
const fs = require('fs')

class DatabaseConnection {
  constructor() {
    this.db = null
  }

  async initialize() {
    // Get appropriate data directory
    const userDataPath = app.getPath('userData')
    const dbPath = path.join(userDataPath, 'pharmacy.db')

    // Create directory if it doesn't exist
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })

    // Open database
    this.db = new Database(dbPath, {
      verbose: console.log // Log SQL in development
    })

    // Enable foreign keys
    this.db.pragma('foreign_keys = ON')

    // Enable WAL mode for better concurrency
    this.db.pragma('journal_mode = WAL')

    // Load schema if new database
    if (!this.hasSchema()) {
      await this.createSchema()
    }

    return this.db
  }

  hasSchema() {
    const result = this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type='table' AND name='products'
    `).get()

    return !!result
  }

  async createSchema() {
    const schemaSQL = fs.readFileSync(
      path.join(__dirname, 'schema.sql'),
      'utf8'
    )

    // Execute schema (supports multiple statements)
    this.db.exec(schemaSQL)
  }

  getConnection() {
    if (!this.db) {
      throw new Error('Database not initialized')
    }
    return this.db
  }

  close() {
    if (this.db) {
      this.db.close()
    }
  }
}

module.exports = new DatabaseConnection()
```

**Repository Pattern (Data Access Layer)**:

```javascript
// electron/api/repositories/ProductRepository.js
const dbConnection = require('../database/connection')

class ProductRepository {
  constructor() {
    this.db = dbConnection.getConnection()
  }

  findAll(filters = {}) {
    let query = `
      SELECT p.*, c.name as category_name
      FROM products p
      LEFT JOIN product_categories c ON p.category_id = c.id
      WHERE p.deleted_at IS NULL
    `

    const params = []

    if (filters.category_id) {
      query += ` AND p.category_id = ?`
      params.push(filters.category_id)
    }

    if (filters.status) {
      query += ` AND p.status = ?`
      params.push(filters.status)
    }

    if (filters.search) {
      query += ` AND (p.name LIKE ? OR p.sku LIKE ? OR p.barcode LIKE ?)`
      const searchTerm = `%${filters.search}%`
      params.push(searchTerm, searchTerm, searchTerm)
    }

    query += ` ORDER BY p.name ASC`

    if (filters.limit) {
      query += ` LIMIT ?`
      params.push(filters.limit)

      if (filters.offset) {
        query += ` OFFSET ?`
        params.push(filters.offset)
      }
    }

    return this.db.prepare(query).all(...params)
  }

  findById(id) {
    return this.db.prepare(`
      SELECT p.*, c.name as category_name
      FROM products p
      LEFT JOIN product_categories c ON p.category_id = c.id
      WHERE p.id = ? AND p.deleted_at IS NULL
    `).get(id)
  }

  findByBarcode(barcode) {
    return this.db.prepare(`
      SELECT p.*, c.name as category_name
      FROM products p
      LEFT JOIN product_categories c ON p.category_id = c.id
      LEFT JOIN product_barcodes pb ON p.id = pb.product_id
      WHERE (p.barcode = ? OR pb.barcode = ?)
        AND p.deleted_at IS NULL
      LIMIT 1
    `).get(barcode, barcode)
  }

  create(product) {
    const stmt = this.db.prepare(`
      INSERT INTO products (
        id, organization_id, name, description, category_id,
        sku, barcode, unit_of_measure, cost_price, selling_price,
        reorder_level, is_prescription_required, is_controlled_substance,
        status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)

    const result = stmt.run(
      product.id,
      product.organization_id,
      product.name,
      product.description,
      product.category_id,
      product.sku,
      product.barcode,
      product.unit_of_measure,
      product.cost_price,
      product.selling_price,
      product.reorder_level || 0,
      product.is_prescription_required ? 1 : 0,
      product.is_controlled_substance ? 1 : 0,
      product.status || 'active'
    )

    return this.findById(product.id)
  }

  update(id, product) {
    const stmt = this.db.prepare(`
      UPDATE products
      SET name = ?,
          description = ?,
          category_id = ?,
          sku = ?,
          barcode = ?,
          unit_of_measure = ?,
          cost_price = ?,
          selling_price = ?,
          reorder_level = ?,
          is_prescription_required = ?,
          is_controlled_substance = ?,
          status = ?,
          updated_at = datetime('now')
      WHERE id = ? AND deleted_at IS NULL
    `)

    stmt.run(
      product.name,
      product.description,
      product.category_id,
      product.sku,
      product.barcode,
      product.unit_of_measure,
      product.cost_price,
      product.selling_price,
      product.reorder_level,
      product.is_prescription_required ? 1 : 0,
      product.is_controlled_substance ? 1 : 0,
      product.status,
      id
    )

    return this.findById(id)
  }

  delete(id) {
    // Soft delete
    const stmt = this.db.prepare(`
      UPDATE products
      SET deleted_at = datetime('now'),
          status = 'discontinued',
          updated_at = datetime('now')
      WHERE id = ?
    `)

    stmt.run(id)
  }

  getStock(productId, branchId) {
    return this.db.prepare(`
      SELECT * FROM v_product_stock
      WHERE product_id = ? AND branch_id = ?
    `).get(productId, branchId)
  }
}

module.exports = new ProductRepository()
```

**Service Layer (Business Logic)**:

```javascript
// electron/api/services/ProductService.js
const ProductRepository = require('../repositories/ProductRepository')
const AuditService = require('./AuditService')
const { v4: uuidv4 } = require('uuid')

class ProductService {
  async getAllProducts(filters, userId) {
    try {
      const products = ProductRepository.findAll(filters)

      // Log access for audit
      await AuditService.log({
        user_id: userId,
        action: 'VIEW_PRODUCTS',
        entity_type: 'products',
        changes: { filters }
      })

      return products
    } catch (error) {
      console.error('Error getting products:', error)
      throw error
    }
  }

  async getProductById(id, userId) {
    const product = ProductRepository.findById(id)

    if (!product) {
      throw new Error('Product not found')
    }

    await AuditService.log({
      user_id: userId,
      action: 'VIEW_PRODUCT',
      entity_type: 'products',
      entity_id: id
    })

    return product
  }

  async createProduct(productData, userId) {
    // Validation
    if (!productData.name) {
      throw new Error('Product name is required')
    }

    if (productData.selling_price < productData.cost_price) {
      throw new Error('Selling price cannot be less than cost price')
    }

    // Check license limit (from Part 2)
    await LicenseEnforcer.checkProductLimit()

    // Generate ID
    const product = {
      ...productData,
      id: uuidv4()
    }

    const created = ProductRepository.create(product)

    // Audit log
    await AuditService.log({
      user_id: userId,
      action: 'CREATE_PRODUCT',
      entity_type: 'products',
      entity_id: created.id,
      changes: { after: created }
    })

    return created
  }

  async updateProduct(id, productData, userId) {
    const existing = ProductRepository.findById(id)

    if (!existing) {
      throw new Error('Product not found')
    }

    const updated = ProductRepository.update(id, productData)

    // Audit log with before/after
    await AuditService.log({
      user_id: userId,
      action: 'UPDATE_PRODUCT',
      entity_type: 'products',
      entity_id: id,
      changes: {
        before: existing,
        after: updated
      }
    })

    return updated
  }

  async deleteProduct(id, userId) {
    const existing = ProductRepository.findById(id)

    if (!existing) {
      throw new Error('Product not found')
    }

    ProductRepository.delete(id)

    await AuditService.log({
      user_id: userId,
      action: 'DELETE_PRODUCT',
      entity_type: 'products',
      entity_id: id,
      changes: { before: existing }
    })
  }
}

module.exports = new ProductService()
```

**Express API Routes**:

```javascript
// electron/api/routes/products.js
const express = require('express')
const router = express.Router()
const ProductService = require('../services/ProductService')
const { authMiddleware } = require('../middleware/auth')
const { validateRequest } = require('../middleware/validation')
const { z } = require('zod')

// Validation schemas
const createProductSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().optional(),
  category_id: z.string().uuid().optional(),
  sku: z.string().optional(),
  barcode: z.string().optional(),
  unit_of_measure: z.string().default('unit'),
  cost_price: z.number().min(0),
  selling_price: z.number().min(0),
  reorder_level: z.number().int().min(0).default(0),
  is_prescription_required: z.boolean().default(false),
  is_controlled_substance: z.boolean().default(false)
})

// GET /api/products
router.get('/', authMiddleware, async (req, res) => {
  try {
    const filters = {
      category_id: req.query.category_id,
      status: req.query.status,
      search: req.query.search,
      limit: parseInt(req.query.limit) || 100,
      offset: parseInt(req.query.offset) || 0
    }

    const products = await ProductService.getAllProducts(filters, req.user.id)

    res.json({
      success: true,
      data: products,
      pagination: {
        limit: filters.limit,
        offset: filters.offset
      }
    })
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    })
  }
})

// GET /api/products/:id
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const product = await ProductService.getProductById(req.params.id, req.user.id)

    res.json({
      success: true,
      data: product
    })
  } catch (error) {
    res.status(404).json({
      success: false,
      error: error.message
    })
  }
})

// POST /api/products
router.post('/',
  authMiddleware,
  validateRequest(createProductSchema),
  async (req, res) => {
    try {
      const product = await ProductService.createProduct(req.body, req.user.id)

      res.status(201).json({
        success: true,
        data: product
      })
    } catch (error) {
      res.status(400).json({
        success: false,
        error: error.message
      })
    }
  }
)

// PUT /api/products/:id
router.put('/:id',
  authMiddleware,
  validateRequest(createProductSchema),
  async (req, res) => {
    try {
      const product = await ProductService.updateProduct(
        req.params.id,
        req.body,
        req.user.id
      )

      res.json({
        success: true,
        data: product
      })
    } catch (error) {
      res.status(400).json({
        success: false,
        error: error.message
      })
    }
  }
)

// DELETE /api/products/:id
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    await ProductService.deleteProduct(req.params.id, req.user.id)

    res.json({
      success: true,
      message: 'Product deleted successfully'
    })
  } catch (error) {
    res.status(400).json({
      success: false,
      error: error.message
    })
  }
})

module.exports = router
```

**Express Server Setup**:

```javascript
// electron/api/server.js
const express = require('express')
const cors = require('cors')
const dbConnection = require('./database/connection')

class APIServer {
  constructor() {
    this.app = express()
    this.server = null
  }

  async initialize() {
    // Initialize database
    await dbConnection.initialize()

    // Middleware
    this.app.use(express.json())
    this.app.use(cors({
      origin: 'http://localhost:5173' // Vite dev server or file://
    }))

    // Request logging
    this.app.use((req, res, next) => {
      console.log(`${req.method} ${req.path}`)
      next()
    })

    // Routes
    this.app.use('/api/auth', require('./routes/auth'))
    this.app.use('/api/products', require('./routes/products'))
    this.app.use('/api/inventory', require('./routes/inventory'))
    this.app.use('/api/sales', require('./routes/sales'))
    this.app.use('/api/customers', require('./routes/customers'))
    this.app.use('/api/prescriptions', require('./routes/prescriptions'))
    this.app.use('/api/reports', require('./routes/reports'))
    this.app.use('/api/users', require('./routes/users'))
    this.app.use('/api/audit', require('./routes/audit'))
    this.app.use('/api/licenses', require('./routes/licenses'))

    // Error handler
    this.app.use((err, req, res, next) => {
      console.error('API Error:', err)
      res.status(500).json({
        success: false,
        error: err.message || 'Internal server error'
      })
    })

    return this.app
  }

  start(port = 3001) {
    return new Promise((resolve) => {
      this.server = this.app.listen(port, 'localhost', () => {
        console.log(`API server running on http://localhost:${port}`)
        resolve(this.server)
      })
    })
  }

  stop() {
    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(() => {
          dbConnection.close()
          resolve()
        })
      } else {
        resolve()
      }
    })
  }
}

module.exports = new APIServer()
```

**Electron Main Process Integration**:

```javascript
// electron/main.js
const { app, BrowserWindow } = require('electron')
const path = require('path')
const apiServer = require('./api/server')

let mainWindow
let server

async function createWindow() {
  // Start API server
  await apiServer.initialize()
  server = await apiServer.start(3001)

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  // Load React app
  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:5173')
    mainWindow.webContents.openDevTools()
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }
}

app.whenReady().then(createWindow)

app.on('window-all-closed', async () => {
  await apiServer.stop()
  app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow()
  }
})
```

**Frontend API Client (Update existing services)**:

```javascript
// src/services/api/client.js
const API_BASE_URL = 'http://localhost:3001/api'

class APIClient {
  constructor() {
    this.token = localStorage.getItem('auth_token')
  }

  setToken(token) {
    this.token = token
    localStorage.setItem('auth_token', token)
  }

  clearToken() {
    this.token = null
    localStorage.removeItem('auth_token')
  }

  async request(endpoint, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...options.headers
    }

    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`
    }

    const response = await fetch(`${API_BASE_URL}${endpoint}`, {
      ...options,
      headers
    })

    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.error || 'Request failed')
    }

    return data
  }

  // Products
  async getProducts(filters = {}) {
    const params = new URLSearchParams(filters)
    return this.request(`/products?${params}`)
  }

  async getProduct(id) {
    return this.request(`/products/${id}`)
  }

  async createProduct(product) {
    return this.request('/products', {
      method: 'POST',
      body: JSON.stringify(product)
    })
  }

  async updateProduct(id, product) {
    return this.request(`/products/${id}`, {
      method: 'PUT',
      body: JSON.stringify(product)
    })
  }

  async deleteProduct(id) {
    return this.request(`/products/${id}`, {
      method: 'DELETE'
    })
  }

  // Sales
  async createSale(sale) {
    return this.request('/sales', {
      method: 'POST',
      body: JSON.stringify(sale)
    })
  }

  // ... other methods
}

export default new APIClient()
```

**Update React Query hooks**:

```javascript
// src/hooks/useProducts.js
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import api from '../services/api/client'

export function useProducts(filters = {}) {
  return useQuery({
    queryKey: ['products', filters],
    queryFn: () => api.getProducts(filters)
  })
}

export function useProduct(id) {
  return useQuery({
    queryKey: ['products', id],
    queryFn: () => api.getProduct(id),
    enabled: !!id
  })
}

export function useCreateProduct() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: api.createProduct,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['products'] })
    }
  })
}

export function useUpdateProduct() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ id, ...product }) => api.updateProduct(id, product),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['products'] })
    }
  })
}

export function useDeleteProduct() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: api.deleteProduct,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['products'] })
    }
  })
}
```

---

### 3.6 Data Encryption with SQLCipher

```javascript
// electron/api/database/connection.js (Updated)
const Database = require('@journeyapps/sqlcipher').Database
const crypto = require('crypto')
const os = require('os')

class SecureDatabase {
  constructor() {
    this.db = null
    this.encryptionKey = this.getEncryptionKey()
  }

  getEncryptionKey() {
    // Derive key from machine-specific data
    const machineId = require('node-machine-id').machineIdSync()
    const hostname = os.hostname()

    // Create deterministic but unique key
    const key = crypto
      .createHash('sha256')
      .update(`${machineId}:${hostname}:nesisoft-pharmacy-v1`)
      .digest('hex')

    return key
  }

  async initialize() {
    const userDataPath = app.getPath('userData')
    const dbPath = path.join(userDataPath, 'pharmacy.db')

    this.db = new Database(dbPath)

    // Set encryption key
    this.db.pragma(`key = '${this.encryptionKey}'`)

    // Verify database is readable
    try {
      this.db.prepare('SELECT count(*) FROM sqlite_master').get()
    } catch (error) {
      throw new Error('Failed to decrypt database. Invalid encryption key.')
    }

    // Enable foreign keys and WAL mode
    this.db.pragma('foreign_keys = ON')
    this.db.pragma('journal_mode = WAL')

    if (!this.hasSchema()) {
      await this.createSchema()
    }

    return this.db
  }
}
```

---

### 3.7 Migration Strategy from IndexedDB to SQLite

**Step 1: Export existing data**

```javascript
// src/utils/exportData.js
import { db } from '../services/database/db'

export async function exportAllData() {
  const data = {}

  // Export all tables
  data.organizations = await db.organizations.toArray()
  data.users = await db.users.toArray()
  data.products = await db.products.toArray()
  data.inventory = await db.inventory.toArray()
  data.sales = await db.sales.toArray()
  data.customers = await db.customers.toArray()
  // ... all other tables

  // Download as JSON file
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json'
  })

  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `pharmacy-data-export-${Date.now()}.json`
  a.click()

  return data
}
```

**Step 2: Import into SQLite**

```javascript
// electron/api/services/MigrationService.js
const fs = require('fs')
const dbConnection = require('../database/connection')

class MigrationService {
  async importFromIndexedDB(jsonFilePath) {
    const data = JSON.parse(fs.readFileSync(jsonFilePath, 'utf8'))
    const db = dbConnection.getConnection()

    // Wrap in transaction for performance
    const insertMany = db.transaction((tableName, records) => {
      for (const record of records) {
        const columns = Object.keys(record).join(', ')
        const placeholders = Object.keys(record).map(() => '?').join(', ')

        const stmt = db.prepare(`
          INSERT OR REPLACE INTO ${tableName} (${columns})
          VALUES (${placeholders})
        `)

        stmt.run(...Object.values(record))
      }
    })

    // Import each table
    if (data.organizations) {
      insertMany('organizations', data.organizations)
    }

    if (data.users) {
      insertMany('users', data.users)
    }

    if (data.products) {
      insertMany('products', data.products)
    }

    // ... import all tables

    console.log('Migration completed successfully')
  }
}

module.exports = new MigrationService()
```

---

### 3.8 Backup & Restore

```javascript
// electron/api/services/BackupService.js
const fs = require('fs')
const path = require('path')
const { app, dialog } = require('electron')

class BackupService {
  getBackupDirectory() {
    const userDataPath = app.getPath('userData')
    const backupDir = path.join(userDataPath, 'backups')

    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true })
    }

    return backupDir
  }

  async createBackup() {
    const dbPath = path.join(app.getPath('userData'), 'pharmacy.db')
    const backupDir = this.getBackupDirectory()
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
    const backupPath = path.join(backupDir, `pharmacy-backup-${timestamp}.db`)

    // Copy database file
    fs.copyFileSync(dbPath, backupPath)

    // Also copy WAL and SHM files if they exist
    if (fs.existsSync(`${dbPath}-wal`)) {
      fs.copyFileSync(`${dbPath}-wal`, `${backupPath}-wal`)
    }
    if (fs.existsSync(`${dbPath}-shm`)) {
      fs.copyFileSync(`${dbPath}-shm`, `${backupPath}-shm`)
    }

    return backupPath
  }

  async restoreBackup(backupPath) {
    const dbPath = path.join(app.getPath('userData'), 'pharmacy.db')

    // Close current connection
    dbConnection.close()

    // Restore backup
    fs.copyFileSync(backupPath, dbPath)

    // Reinitialize connection
    await dbConnection.initialize()
  }

  async autoBackup() {
    // Create backup every 24 hours
    setInterval(async () => {
      try {
        const backupPath = await this.createBackup()
        console.log('Auto-backup created:', backupPath)

        // Keep only last 30 backups
        await this.cleanOldBackups(30)
      } catch (error) {
        console.error('Auto-backup failed:', error)
      }
    }, 24 * 60 * 60 * 1000)
  }

  async cleanOldBackups(keepCount = 30) {
    const backupDir = this.getBackupDirectory()
    const files = fs.readdirSync(backupDir)
      .filter(f => f.startsWith('pharmacy-backup-') && f.endsWith('.db'))
      .map(f => ({
        name: f,
        path: path.join(backupDir, f),
        time: fs.statSync(path.join(backupDir, f)).mtime.getTime()
      }))
      .sort((a, b) => b.time - a.time)

    // Delete old backups
    for (let i = keepCount; i < files.length; i++) {
      fs.unlinkSync(files[i].path)
    }
  }
}

module.exports = new BackupService()
```

---

### 3.9 Performance Optimization

```javascript
// electron/api/database/performance.js

class PerformanceOptimizer {
  static applyOptimizations(db) {
    // Increase cache size to 10MB
    db.pragma('cache_size = -10000')

    // Use memory-mapped I/O (faster reads)
    db.pragma('mmap_size = 30000000000')

    // Synchronous mode OFF for better performance (data still safe with WAL)
    db.pragma('synchronous = NORMAL')

    // Increase page size for better performance
    db.pragma('page_size = 4096')

    // Optimize query planner
    db.pragma('optimize')

    // Analyze database for better query plans
    db.exec('ANALYZE')
  }

  static createIndexes(db) {
    // Critical indexes for performance
    const indexes = [
      'CREATE INDEX IF NOT EXISTS idx_sales_date ON sales(created_at DESC)',
      'CREATE INDEX IF NOT EXISTS idx_inventory_product_branch ON inventory(product_id, branch_id)',
      'CREATE INDEX IF NOT EXISTS idx_stock_movements_date ON stock_movements(created_at DESC)',
      'CREATE INDEX IF NOT EXISTS idx_products_category_status ON products(category_id, status)',
      'CREATE INDEX IF NOT EXISTS idx_sale_items_product ON sale_items(product_id)'
    ]

    for (const index of indexes) {
      db.exec(index)
    }
  }

  static enableQueryLogging(db) {
    // Log slow queries (> 100ms)
    db.prepare = new Proxy(db.prepare, {
      apply(target, thisArg, args) {
        const stmt = target.apply(thisArg, args)

        // Wrap execution methods
        stmt.run = new Proxy(stmt.run, {
          apply(runTarget, runThisArg, runArgs) {
            const start = performance.now()
            const result = runTarget.apply(runThisArg, runArgs)
            const duration = performance.now() - start

            if (duration > 100) {
              console.warn(`Slow query (${duration.toFixed(2)}ms):`, args[0])
            }

            return result
          }
        })

        return stmt
      }
    })
  }
}

module.exports = PerformanceOptimizer
```

---

### 3.10 Comparison: Current vs Recommended

| Aspect | Current (IndexedDB) | Recommended (SQLite + API) |
|--------|--------------------|-----------------------------|
| **Performance** | Moderate (async overhead) | Excellent (synchronous, in-process) |
| **Data Security** | None (plain text) | AES-256 encryption with SQLCipher |
| **Transaction Safety** | Limited | Full ACID compliance |
| **Query Capabilities** | Basic | Full SQL with views, triggers, CTEs |
| **Backup** | Manual export | Single file copy + auto-backup |
| **Data Integrity** | No foreign keys | Full relational integrity |
| **Concurrency** | Single tab | Multi-process with WAL mode |
| **Storage Limit** | 50-100MB | 280TB (theoretical), 100s of GB (practical) |
| **Scalability** | Limited | Excellent for desktop |
| **Debugging** | Difficult | Standard SQL tools |
| **Migration** | Browser-dependent | Standard SQL dump/restore |
| **Validation** | Client-side only | Server-side + client-side |
| **License Enforcement** | None (easily bypassed) | Server-side (secure) |

---

## Implementation Roadmap

### Phase 1: Foundation (Weeks 1-4)

**Week 1-2: Desktop App Setup**
- [ ] Set up Electron project structure
- [ ] Configure build pipeline (electron-builder)
- [ ] Implement basic window management
- [ ] Set up development environment (hot reload)
- [ ] Configure code signing for distribution

**Week 3-4: Database Layer**
- [ ] Create SQLite schema (based on IndexedDB)
- [ ] Implement database connection manager
- [ ] Set up SQLCipher encryption
- [ ] Create repository layer for all entities
- [ ] Write database migrations system

### Phase 2: API Layer (Weeks 5-8)

**Week 5-6: Express API**
- [ ] Set up Express server in Electron main process
- [ ] Implement authentication middleware (JWT)
- [ ] Create all API routes (products, sales, inventory, etc.)
- [ ] Add request validation (Zod schemas)
- [ ] Implement error handling

**Week 7-8: Business Logic**
- [ ] Port all services to server-side
- [ ] Implement license enforcement
- [ ] Add audit logging
- [ ] Create backup/restore functionality
- [ ] Write unit tests for services

### Phase 3: License Management (Weeks 9-10)

**Week 9: License Server**
- [ ] Set up cloud backend (Node.js + PostgreSQL)
- [ ] Implement license key generation (RSA)
- [ ] Create activation/validation endpoints
- [ ] Add hardware fingerprinting
- [ ] Build admin dashboard for license management

**Week 10: Desktop Integration**
- [ ] Implement desktop license activation
- [ ] Add offline grace period (30 days)
- [ ] Create feature gating in API layer
- [ ] Build upgrade prompts in UI
- [ ] Test license enforcement

### Phase 4: Frontend Migration (Weeks 11-12)

**Week 11: API Client**
- [ ] Create API client service (fetch/axios)
- [ ] Update all React Query hooks
- [ ] Remove IndexedDB dependencies
- [ ] Test all CRUD operations
- [ ] Handle API errors gracefully

**Week 12: Data Migration**
- [ ] Build IndexedDB export tool
- [ ] Create SQLite import service
- [ ] Add migration wizard in app
- [ ] Test migration with sample data
- [ ] Document migration process

### Phase 5: Missing Features (Weeks 13-18)

**Week 13-14: Purchase Orders**
- [ ] Design PO workflow
- [ ] Create PO database tables
- [ ] Build PO creation UI
- [ ] Implement approval workflow
- [ ] Add supplier integration

**Week 15-16: Goods Receiving**
- [ ] Design receiving workflow
- [ ] Create GRN (Goods Received Note) tables
- [ ] Build receiving UI
- [ ] Implement variance tracking
- [ ] Link to purchase orders

**Week 17: Barcode Label Printing**
- [ ] Integrate barcode library (jsbarcode)
- [ ] Design label templates
- [ ] Implement label printing
- [ ] Support bulk printing
- [ ] Add custom label layouts

**Week 18: Notifications**
- [ ] Set up email service (SendGrid/AWS SES)
- [ ] Implement SMS service (Twilio)
- [ ] Create notification templates
- [ ] Add notification preferences
- [ ] Schedule automated alerts

### Phase 6: Advanced Features (Weeks 19-22)

**Week 19: Payment Integration**
- [ ] Integrate Stripe/Square for cards
- [ ] Add mobile money (Mpesa, etc.)
- [ ] Implement payment reconciliation
- [ ] Add receipt generation
- [ ] Test payment flows

**Week 20: Advanced Reporting**
- [ ] Build dashboard with KPIs
- [ ] Add trend analysis charts
- [ ] Implement ABC analysis
- [ ] Create profitability reports
- [ ] Add scheduled report delivery

**Week 21: Drug Interaction Checking**
- [ ] Integrate drug database (DrugBank)
- [ ] Implement interaction checking
- [ ] Add allergy warnings
- [ ] Create clinical decision support
- [ ] Test with pharmacist feedback

**Week 22: Multi-warehouse Transfer**
- [ ] Design transfer workflow
- [ ] Create transfer tables
- [ ] Build transfer UI
- [ ] Implement approval process
- [ ] Add transit tracking

### Phase 7: Polish & Testing (Weeks 23-24)

**Week 23: Testing**
- [ ] Write unit tests (80% coverage target)
- [ ] Create integration tests
- [ ] Perform E2E testing (Playwright)
- [ ] Conduct user acceptance testing
- [ ] Fix critical bugs

**Week 24: Launch Preparation**
- [ ] Create installer packages (Windows/Mac/Linux)
- [ ] Write user documentation
- [ ] Create video tutorials
- [ ] Set up support system
- [ ] Prepare marketing materials

---

## Conclusion & Recommendations

### Summary of Findings

**1. Current System Strengths**:
- ✅ Well-structured codebase with modern React
- ✅ Comprehensive POS and inventory features
- ✅ Good RBAC and audit logging
- ✅ Offline-first architecture foundation

**2. Critical Gaps**:
- ⚠️ No backend = No security or license enforcement
- ⚠️ Missing purchase orders & goods receiving
- ⚠️ IndexedDB limitations for production use
- ⚠️ License system can be bypassed trivially

**3. Desktop App Transition**:
- ✅ SQLite is EXCELLENT choice for offline-first desktop
- ✅ Electron + Express API = Best architecture
- ⚠️ License management needs complete rebuild
- ✅ Current React app can be reused mostly as-is

---

### Strategic Recommendations

**Immediate Actions (Next 30 Days)**:

1. **Decision Point**: Choose between:
   - **Option A**: Full rewrite (6 months, production-ready)
   - **Option B**: Gradual migration (9 months, lower risk)

2. **Quick Wins**:
   - Export current data from IndexedDB (backup)
   - Set up Electron project skeleton
   - Design license server architecture
   - Create product roadmap with priorities

3. **Resource Planning**:
   - 1-2 full-stack developers
   - 1 QA tester (part-time)
   - Budget for:
     - Cloud hosting (license server): $50-100/month
     - Code signing certificates: $400-800/year
     - Payment gateway fees: 2.9% + $0.30/transaction
     - SMS/Email service: ~$0.01/message

**Competitive Positioning**:

**Target Market**: Small to medium independent pharmacies (1-5 locations)

**Value Proposition**:
> "Enterprise pharmacy software at 1/5th the price. Modern, easy-to-use, works offline. Get started in minutes, not months."

**Pricing Strategy**:
- **Basic**: Free (1 user, 500 products) → Drive adoption
- **Standard**: $49/month (3 users, 5K products) → Core revenue
- **Professional**: $99/month (10 users, unlimited) → Growth customers
- **Enterprise**: $299/month (unlimited) → Large pharmacies

**Target ARR**: $50K-500K in first year (100-500 paid customers)

---

### Technology Recommendations

**Final Tech Stack**:

```
Frontend:
  - React 19 (keep current)
  - TailwindCSS (keep current)
  - React Query (keep current)
  - Zustand (keep current)

Desktop:
  - Electron 28+ (or Tauri for lighter footprint)
  - electron-builder for packaging

Backend (in Electron):
  - Express.js for API
  - better-sqlite3 for database
  - SQLCipher for encryption
  - Zod for validation
  - bcrypt for password hashing

License Server (Cloud):
  - Node.js + Express
  - PostgreSQL (for license management)
  - Redis (for caching)
  - JWT for authentication

Testing:
  - Vitest (unit tests)
  - Playwright (E2E tests)
  - React Testing Library (component tests)

DevOps:
  - GitHub Actions (CI/CD)
  - Sentry (error tracking - already integrated)
  - Google Analytics (usage analytics)
```

---

### Risk Assessment & Mitigation

| Risk | Impact | Probability | Mitigation |
|------|--------|-------------|------------|
| **License server downtime** | High | Low | 30-day offline grace period |
| **Data loss during migration** | Critical | Medium | Mandatory backup before migration |
| **Performance issues with large datasets** | Medium | Medium | Implement pagination, indexing |
| **User resistance to desktop app** | Medium | Low | Keep web version as option |
| **Piracy/license bypassing** | High | Medium | Hardware binding + server validation |
| **Competition from big players** | High | Medium | Focus on niche markets, lower pricing |
| **Regulatory compliance** | Critical | Low | Consult pharmacy regulations expert |

---

### Next Steps

**Recommended Immediate Actions**:

1. ✅ **Week 1**: Review this analysis with stakeholders
2. ✅ **Week 2**: Make decision on Option A vs Option B
3. ✅ **Week 3**: Create detailed project plan with milestones
4. ✅ **Week 4**: Begin Phase 1 (Foundation setup)

**Questions to Answer**:

1. What is your target launch date?
2. What is your development budget?
3. Which features are must-have vs nice-to-have?
4. What markets will you target first?
5. Do you have pharmacy domain expertise available?

---

## Final Verdict

Your Pharmacy Management System has a **strong foundation** with modern architecture and comprehensive features. However, transitioning to a production-grade desktop application requires significant work in three key areas:

1. **Backend Infrastructure** (Critical) - SQLite + Express API
2. **License Management** (Critical) - Secure server-based validation
3. **Missing Features** (High) - Purchase orders, integrations

**Investment Required**:
- **Time**: 6-9 months with 2 developers
- **Cost**: $50K-100K (salaries + infrastructure)
- **ROI**: Potential $50K-500K ARR in first year

**Recommendation**: **Proceed with full desktop transition** using SQLite + Electron + Express API architecture. The current web-based system is a great prototype but not production-ready for commercial deployment.

The market opportunity is strong, your features are competitive, and with proper licensing + missing features, you can compete effectively in the small-to-medium pharmacy market segment.

---

**Document Prepared By**: Claude (Anthropic)
**Date**: December 25, 2025
**Version**: 1.0

For questions or clarifications, please review with your development team.
