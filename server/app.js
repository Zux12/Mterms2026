// server/app.js
require('dotenv').config();
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
const session = require('express-session');
const MongoStore = require('connect-mongo');

const pricingRouter = require('./routes/pricing');
const registrationsRouter = require('./routes/registrations');
const uploadsRouter = require('./routes/uploads');
const authRouter = require('./routes/auth');
const adminRouter = require('./routes/admin');
const reviewerRouter = require('./routes/reviewer');
const igniteRouter = require('./routes/ignite');
const igniteAIRouter = require('./routes/igniteAI');
const analyticsRouter = require('./routes/analytics');
const mtermsAIRouter = require('./routes/mtermsAI');
const liveRouter = require('./routes/live');
const presenterFeedbackRouter = require('./routes/mtermsPresenterFeedback');
const mtermsMomentsRouter = require('./routes/mtermsMoments');
const liveAnalyticsRouter =
  require('./routes/liveAnalytics');
const birtExpertsRouter = require('./birt/experts');
const birtMembershipRouter = require('./birt/membership');
const birtExpertsAdminRouter = require('./birt/experts-admin');
const birtNewsletterTestRouter = require('./birt/newsletter-test');
const birtNewsletterSubscriptionsRouter = require('./birt/newsletter-subscriptions');
const pharmaQuest = require('./birt/pharmaquest/routes');
const birtNewsletterScheduler = require('./birt/newsletter-scheduler');

const {
  setupMtermsIrc
} = require('./socket/mtermsIrc');

const app = express();
const server =
  http.createServer(
    app
  );


const io =
  new Server(
    server,
    {
      cors:{
        origin:[
          'https://www.mterms2026.com',
          'https://mterms2026.com',
          'https://zux12.github.io'
        ],
        credentials:true
      }
    }
  );


setupMtermsIrc(
  io
);


app.use('/connect-admin', require('./oilandgas/connect-owner').createConnectOwnerRouter({database:()=>mongoose.connection.useDb('oilandgas',{useCache:true}).db}));

const oilandgasMembershipRouter = require('./oilandgas/membership');
app.use('/api/oilandgas/membership', oilandgasMembershipRouter);
app.use('/api/oilandgas/contact', require('./oilandgas/contact'));
app.use('/api/oilandgas/articles', require('./oilandgas/articles'));
app.use('/api/oilandgas/publications', require('./oilandgas/publications'));
app.use('/api/oilandgas/editor', require('./oilandgas/public-reader'));
app.use('/api/oilandgas/recognition', require('./oilandgas/recognition').publicRouter);
app.use('/api/oilandgas/editor', require('./oilandgas/editor'));

/* JALAN experimental POST ingress: exact path, before original 5 MB parser.
 * All other Mterms routes retain existing parser and session behavior.
 * Draft only; deployment needs separate shared-host router-log approval. */
app.use('/api/jalan/kl-segment-v4102/route', require('./jalan/kl-shared-ingress-v4102'));

/* Parsers */
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true }));

/* ===== CORS + Preflight (stable) ===== */
app.set('trust proxy', 1);

app.use((req, res, next) => {
  const origin = req.headers.origin;
const allowed = new Set([
  'https://www.mterms2026.com',
  'https://mterms2026.com',
  'https://birtlab.com',
  'https://www.birtlab.com',
  'https://zux12.github.io'
]);

  if (origin && allowed.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }

  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

/* Isolated private BIRT Talk Series API; disabled unless explicitly configured. */
require('./birt/talkseries/production-mount').mountAdmin({
  app, express,
  getClient:()=>mongoose.connection.readyState===1 ? mongoose.connection.getClient() : null
});

/* Public read-only Talk Series calendar; never exposes draft records or join links. */
require('./birt/talkseries/public-calendar').mountPublic({
  app,
  getClient:()=>mongoose.connection.readyState===1 ? mongoose.connection.getClient() : null
});

/* ===== Sessions (cross-site cookie for www.mterms2026.com -> herokuapp) ===== */
app.use(session({
  name: 'mterms.sid',
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  store: MongoStore.create({
    mongoUrl: process.env.MTERM2026_DB_URI,
    collectionName: 'sessions',
    ttl: 60 * 60 * 24 * 14
  }),
  cookie: {
    httpOnly: true,
    secure: true,        // required for SameSite=None
    sameSite: 'none',    // required for cross-site cookies
    maxAge: 1000 * 60 * 60 * 24 * 14
  }
}));

/* Static (optional) */
app.use(express.static(path.join(__dirname, '../public')));

/* Health */
app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api/jalan', require('./jalan/routes'));

/* API routes */
app.use('/api/pricing', pricingRouter);
app.use('/api/registrations', registrationsRouter);
app.use('/api/uploads', uploadsRouter);
app.use('/api/auth', authRouter);
app.use('/api/admin', adminRouter);
app.use('/api/ignite', igniteRouter);
app.use('/api/ignite-ai', igniteAIRouter);
app.use('/api/reviewer', reviewerRouter);
app.use('/api/analytics', analyticsRouter);
app.use('/api/mterms-ai', mtermsAIRouter);
app.use('/api/live', liveRouter);
app.use(
  '/api/live-analytics',
  liveAnalyticsRouter
);
app.use('/api/presenter-feedback', presenterFeedbackRouter);
app.use('/api/mterms-moments', mtermsMomentsRouter);
app.use('/api/birt/pharmaquest', pharmaQuest.router);
app.use('/api/birt/experts', birtExpertsRouter);
app.use('/api/birt/membership', birtMembershipRouter);
app.use('/api/birt/admin', birtExpertsAdminRouter);
app.use('/api/birt/newsletter', birtNewsletterTestRouter);
app.use('/api/birt/newsletter', birtNewsletterSubscriptionsRouter);

/* Friendly root */
app.get('/', (req, res) => {
  res.type('text/plain').send('MTERM2026 API is running. Try /api/health or /api/pricing/table');
});

/* Start */
const PORT = process.env.PORT || 3000;
mongoose.connect(
  process.env.MTERM2026_DB_URI
)
  .then(() => {

    console.log(
      'MongoDB connected'
    );


    server.listen(
      PORT,
      () => {

        console.log(
          `Server listening on :${PORT}`
        );
        birtNewsletterScheduler.start();
        pharmaQuest.start();

      }
    );

  })
  .catch(err => {

    console.error(
      'Mongo connection error:',
      err
    );

    process.exit(1);

  });

