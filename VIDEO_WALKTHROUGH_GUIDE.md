# PHBJL777 - Complete Video Walkthrough Guide

## Overview
This guide covers creating two comprehensive walkthrough videos:
1. **User Panel Walkthrough** (Priority 1) - For clients to understand all games and try with demo
2. **Admin Panel Walkthrough** (Priority 2) - For administrators to manage the platform

---

## Video 1: User Panel Walkthrough (Target: ~5-8 minutes)

### Pre-Recording Setup
- **URL**: `http://localhost:3004/`
- **Demo Account**: Click "Demo" button on homepage → Auto-logs in with 1,500 points
- **Resolution**: 1920x1080 minimum
- **Audio**: Clear narration explaining each feature

---

### SECTION 1: Homepage & Demo Access (0:00 - 0:45)

**Script:**
> "Welcome to PHBJL777 - a complete sports betting and casino platform. Let me walk you through the entire user experience. First, notice the clean homepage with banners, trending games, and top winners. The key feature for new users is the **Demo** button - click it to instantly get 1,500 practice points without any registration."

**Actions:**
1. Show homepage with banners carousel
2. Point out "Demo" button in header
3. Click Demo → Show balance updates to 1,500
4. Mention: "This is a fresh practice account - no deposit needed"

---

### SECTION 2: Sports Betting - Live Cricket Match (0:45 - 2:30)

**Script:**
> "Let's start with sports betting. Navigate to Sports and you'll see live matches across cricket, football, tennis, and more. I'll open the live ILT20 match - Dubai Capitals vs Sharjah Warriors."

**Actions:**
1. Click "Sports" or navigate to `/sport`
2. Show match list with live indicators
3. Click on "Dubai Capitals v Sharjah Warriors" (or any live cricket match)
4. **Key Markets to Demonstrate:**
   - **Match Odds** (Back/Lay in blue/pink)
   - **Bookmaker & Bookmaker 2** (Exchange style pricing)
   - **Session Markets**: 15-over runs, innings line, over-by-over
   - **Ball-by-ball**: 1.6 ball run, etc.

**Narration Points:**
- "Match Odds: Back is blue, Lay is pink - multiple price depths available"
- "Bookmaker markets use local pricing style (1666 = 17.66 odds)"
- "Session lines suspend automatically when the over/ball completes"
- "Real-time odds updates - no page refresh needed"
- "Cashout available on Bookmaker markets"

**Special Feature**: Show how finished lines show "Suspended" while future overs stay priced

---

### SECTION 3: Casino Games - 20-20 Teenpatti (2:30 - 4:00)

**Script:**
> "Now let's explore the casino. PHBJL777 offers multiple casino platforms: Our Casino, Premium Casino, Tembo Casino, VIP Casino, and Virtual Casino. Let's start with 20-20 Teenpatti."

**Actions:**
1. Navigate to Casino section
2. Click "20-20 Teenpatti" (`/casino/teenpattit20`)
3. **Show the betting layout:**
   - Player A (1.98) vs Player B (1.98)
   - Side bets: Pair, Colour, Total, Baccarat
   - Round ID display
   - Stake range

**Narration:**
- "Each round is independent - tap a price, enter stake, stake locks against balance"
- "Settlement: Round result names winner → winning box paid, others lose → lock releases"
- "Side bets (Pair, Colour, Total) settle from round description, not just A/B result"
- "Repeat button places same stake on next round"
- "Remove individual Worli chips"

---

### SECTION 4: Casino Games - Unique Roulette (4:00 - 5:00)

**Script:**
> "Next, Unique Roulette - a classic with modern features."

**Actions:**
1. Navigate to `/casino/our-roulette`
2. **Show:**
   - Betting grid (numbers, splits, columns, dozens, red/black, odd/even)
   - Last numbers history (showing 0, 36, etc.)
   - Locked cells = previous spin closed
   - Stake range: 25 to 1,00,000
   - Next spin opens prices again

**Narration:**
- "Straight numbers and outside bets covering the winning pocket settle"
- "Stake range accommodates all player levels"
- "Between spins: prices locked, history visible"

---

### SECTION 5: Other Casino Games Quick Tour (5:00 - 6:00)

**Script:**
> "Let me quickly show the other casino games available."

**Actions (Quick cuts):**
- **Dragon Tiger T20** - Two main boxes + Tie
- **Lucky 7** - Over/Under 7, Odd/Even, Red/Black
- **Baccarat** - Player/Banker/Tie + side bets
- **32 Cards** - Multiple hand options
- **Andar Bahar** - Andar/Bahar + side bets
- **Super Over / 5Five Cricket** - Team A vs Team B (void if tied)
- **Goal** - Scorer markets (shot, header, penalty, free kick)
- **Race to 20** - First to 20 runs/points

**Narration:**
- "All follow same pattern: pick box → stake locks → result publishes → auto-settle"
- "Void rules: Super Over tied = both bets void, stake released"

---

### SECTION 6: Account Features & Demo Benefits (6:00 - 6:45)

**Script:**
> "Let's cover account features. The demo gives you 1,500 points to try everything risk-free."

**Actions:**
1. Show header balance (1,500)
2. Click profile/menu → Show:
   - Transaction history
   - Bet history
   - Responsible gaming tools
   - Language selector (EN, HI, MR, GU, TA)
   - Theme selector

**Narration:**
- "Demo account resets on logout - fresh 1,500 each time"
- "Real accounts: instant deposits, 24/7 withdrawals"
- "Exposure tracking prevents over-betting"

---

### SECTION 7: Closing (6:45 - 7:00)

**Script:**
> "That's PHBJL777 - live sports with Match Odds, Bookmaker, and session markets, plus 15+ casino games all settling in real-time. Try the demo at localhost:3004, or contact us for a live demo. Thank you!"

---

## Video 2: Admin Panel Walkthrough (Target: ~8-12 minutes)

### Pre-Recording Setup
- **URL**: `http://localhost:3004/admin`
- **Credentials**: Username: `admin` | Password: `admin123`
- **Role**: Super Admin (full permissions)

---

### SECTION 1: Login & Dashboard Overview (0:00 - 1:30)

**Script:**
> "Welcome to the PHBJL777 Admin Panel. Login with admin/admin123. The dashboard gives you a real-time pulse of the entire platform."

**Actions:**
1. Show login screen
2. Enter credentials → Login
3. **Dashboard tour:**
   - Total users, active users
   - Total exposure, total balance
   - Today's P&L
   - Live matches count
   - Recent transactions
   - Top winners/losers

**Narration:**
- "Role-based access: Super Admin > Admin > Sub Admin > Master > Agent > User"
- "All permissions controlled via PCODE system"

---

### SECTION 2: User Management (1:30 - 3:30)

**Script:**
> "User management is the core of daily operations."

**Actions:**
1. Navigate to **User List** (`/admin/users` or similar)
2. **Show features:**
   - Search/filter by username, role, status
   - Pagination
   - Columns: Username, Role, Balance, Exposure, Status, Parent, Actions
3. **Demonstrate:**
   - **View user details** - full profile, bet history, transactions
   - **Credit/Debit balance** - instant adjustment
   - **Lock/Unlock betting** - per user
   - **Set exposure limits**
   - **Change password** (force reset)
   - **View login history**
   - **Agent assignment** - move users between uplines

**Narration:**
- "Hierarchy: Admin → Super Master → Master → Agent → User"
- "Balance changes reflect instantly on user side"
- "Exposure limit prevents users from betting beyond their means"

---

### SECTION 3: Banking - Deposits & Withdrawals (3:30 - 5:00)

**Script:**
> "Banking module handles all money movement."

**Actions:**
1. Navigate to **Deposit Requests**
2. **Show:**
   - Pending/Approved/Rejected tabs
   - UTR verification
   - Amount, user, timestamp
   - **Approve/Reject** with one click
   - Bulk actions
3. Navigate to **Withdrawal Requests**
4. **Show:**
   - Bank details verification
   - Min/Max limits enforcement
   - Auto-approval rules
   - Manual override

**Narration:**
- "Deposits: Instant credit on UTR verification"
- "Withdrawals: Min ₹500, Max ₹1,00,000 (configurable)"
- "Audit trail on every transaction"

---

### SECTION 4: Reports & Analytics (5:00 - 7:00)

**Script:**
> "Comprehensive reporting for business intelligence."

**Actions:**
1. **Profit & Loss Report** - Per user, per date range, per game
2. **Current Bets Report** - Live exposure across all markets
3. **User History** - Complete bet + transaction timeline
4. **Casino Results** - Round-by-round settlement audit
5. **Market Analysis** - Odds movement, volume, liability
6. **Commission Report** - Agent/master earnings
7. **Turnover Report** - Total betting volume

**Narration:**
- "All reports exportable to CSV/PDF"
- "Real-time data - no batch processing delays"
- "P&L auto-calculates from settled bets"

---

### SECTION 5: Sports Management (7:00 - 8:30)

**Script:**
> "Control the sportsbook from here."

**Actions:**
1. **Event Management** - Create/edit fixtures
2. **Market Management** - Open/close/suspend markets
3. **Odds Feed Monitor** - See live feed status
4. **Settlement Control** - Manual settle, void, re-settle
5. **Bookmaker Margins** - Configure margin per sport/market

**Narration:**
- "Match Odds, Bookmaker, Bookmaker 2, Tied Match, Session markets"
- "Auto-settlement on official result publication"
- "Manual override for disputed results"

---

### SECTION 6: Casino Management (8:30 - 10:00)

**Script:**
> "Full control over all casino tables."

**Actions:**
1. **Casino Table List** - All 15+ games across 5 platforms
2. **Result Management** - Publish/verify round results
3. **Table Configuration** - Stake limits, commission, RTP
4. **Live Casino Monitor** - Real-time round status
5. **Provider Settings** - Oxentech, AllApiStore integration

**Narration:**
- "Each table: independent round cycle, auto-settle on result"
- "Teenpatti, Dragon Tiger, Roulette, Baccarat, 32 Cards, Andar Bahar, Lucky 7, Super Over, Goal, Race to 20, etc."
- "Side bets configured per table type"

---

### SECTION 7: Settings & Configuration (10:00 - 11:00)

**Script:**
> "Platform-wide settings."

**Actions:**
1. **Site Settings** - WhatsApp link, min/max withdraw, deposit note
2. **Banner Management** - Home/side banners for user site
3. **Game Access Control** - Per-user game visibility
4. **Role/Permission Matrix** - PCODE assignments
5. **API Configuration** - Remote providers, encryption keys
6. **Telegram Bot** - Secure Auth 2FA setup

**Narration:**
- "Granular game access per user"
- "Banner carousel auto-rotates"
- "All sensitive config encrypted"

---

### SECTION 8: Security & Audit (11:00 - 11:45)

**Script:**
> "Security first."

**Actions:**
1. **Login History** - All admin/user logins with IP, device
2. **Password Change History** - Track credential changes
3. **Activity Log** - Every admin action timestamped
4. **2FA Management** - TOTP + Telegram bot
5. **IP Whitelist/Blacklist**

**Narration:**
- "Immutable audit trail"
- "Session management with auto-timeout"
- "Demo accounts isolated from real funds"

---

### SECTION 9: Closing (11:45 - 12:00)

**Script:**
> "The PHBJL777 Admin Panel gives you complete control - user lifecycle, money movement, game operations, and business intelligence - all in real-time. Ready to manage your platform at scale. Thank you!"

---

## Recording Tips

### Technical
- Use OBS Studio or similar for screen recording
- Record at 1080p/30fps minimum
- Separate audio track for narration (cleaner editing)
- Zoom in on key UI elements (betting slips, odds, buttons)

### Narration Style
- Speak clearly, moderate pace
- Explain "why" not just "what"
- Use client-friendly terminology
- Pause 2-3 seconds between sections for editing

### Post-Production
- Add text overlays for key terms (PCODE, Exposure, Settlement, etc.)
- Chapter markers for each section
- Background music: subtle, corporate
- Intro/outro with PHBJL777 branding

---

## Quick Reference URLs

| Feature | URL |
|---------|-----|
| Homepage | `http://localhost:3004/` |
| Sports | `http://localhost:3004/sport` |
| Live Match (example) | `http://localhost:3004/sport/game/...` |
| Teenpatti 20-20 | `http://localhost:3004/casino/teenpattit20` |
| Unique Roulette | `http://localhost:3004/casino/our-roulette` |
| Admin Login | `http://localhost:3004/admin` |
| Admin Dashboard | `http://localhost:3004/admin/dashboard` |

---

## Demo Account Details
- **Access**: Click "Demo" button on homepage
- **Balance**: 1,500 points (resets on logout)
- **Games**: Full access to all sports & casino
- **No Registration**: Instant, anonymous

---

## Admin Credentials
- **Username**: `admin`
- **Password**: `admin123`
- **Role**: Super Admin (all PCODEs)
- **2FA**: Disabled by default (enable in Security settings)

---

## Key Terminology for Client

| Term | Meaning |
|------|---------|
| **Back** | Bet FOR an outcome (blue) |
| **Lay** | Bet AGAINST an outcome (pink) |
| **Match Odds** | Winner market (exchange style) |
| **Bookmaker** | Local pricing style (1666 = 17.66) |
| **Session** | Over/ball-specific markets |
| **Suspended** | Market closed (event completed) |
| **Exposure** | Potential liability on open bets |
| **PCODE** | Permission code for admin features |
| **Settlement** | Automatic payout on result |
| **Void** | Bet cancelled, stake returned |
| **Cashout** | Early exit at current odds |

---

## File Locations for Assets
- Client spec: `docs/client-spec/index.html`
- Video: `docs/client-spec/PHBJL-sports-casino-walkthrough.mp4`
- Screenshots: `docs/client-spec/01-live-match.png`, `02-session-markets.png`, `03-casino-teen20.png`, `04-casino-roulette.png`