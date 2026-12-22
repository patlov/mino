import { describe, expect, it } from 'vitest';
import {
  type ClassifierMessage,
  type ClassifierThread,
  classify,
  extractDomain,
  type SenderStatsMap,
  type StackOverrideEntry,
} from '../index.js';

interface ClassifierFixture {
  name: string;
  thread: ClassifierThread;
  senderStats?: SenderStatsMap;
  overrides?: StackOverrideEntry[];
  expectedBucket: string;
  expectedSource: 'rule' | 'header' | 'llm' | 'user';
  expectedWeakSingleSoftSignal?: boolean;
}

const ACCOUNT_EMAIL = 'me@example.com';

function msg(overrides: Partial<ClassifierMessage> = {}): ClassifierMessage {
  return {
    fromAddr: 'sender@unknown.example',
    fromName: 'Sender',
    subject: 'Hello',
    snippet: '',
    bodyText: null,
    isSent: false,
    headers: {},
    ...overrides,
  };
}

function singleMsgThread(
  messageOverrides: Partial<ClassifierMessage>,
  threadOverrides: Partial<Omit<ClassifierThread, 'messages'>> = {},
): ClassifierThread {
  const m = msg(messageOverrides);
  return {
    accountEmail: ACCOUNT_EMAIL,
    subject: m.subject,
    ...threadOverrides,
    messages: [m],
  };
}

const FIXTURES: ClassifierFixture[] = [
  // --- 1. User overrides (address > domain > automation & participation) ---
  {
    name: '01: exact address override moves automated Substack newsletter to personal',
    thread: singleMsgThread({
      fromAddr: 'writer@favorite.substack.com',
      fromName: 'Favorite Writer',
      subject: 'Issue #42: Systems Design',
      headers: {
        'list-unsubscribe': '<https://favorite.substack.com/unsub>',
        'list-id': '<favorite.substack.com>',
      },
    }),
    overrides: [
      { matchKind: 'address', matchValue: 'writer@favorite.substack.com', bucket: 'personal' },
    ],
    expectedBucket: 'personal',
    expectedSource: 'user',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '02: domain override moves GitHub notifications to other',
    thread: singleMsgThread({
      fromAddr: 'notifications@github.com',
      fromName: 'GitHub',
      subject: '[org/repo] Fix parser (#108)',
      headers: { 'list-id': '<org/repo.github.com>', precedence: 'list' },
    }),
    overrides: [{ matchKind: 'domain', matchValue: 'github.com', bucket: 'other' }],
    expectedBucket: 'other',
    expectedSource: 'user',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '03: address override wins over domain override regardless of order',
    thread: singleMsgThread({
      fromAddr: 'billing@acme.example',
      fromName: 'Acme Billing',
      subject: 'Monthly statement',
      headers: { 'list-unsubscribe': '<https://acme.example/unsub>' },
    }),
    overrides: [
      { matchKind: 'domain', matchValue: 'acme.example', bucket: 'marketing' },
      { matchKind: 'address', matchValue: 'billing@acme.example', bucket: 'receipts' },
    ],
    expectedBucket: 'receipts',
    expectedSource: 'user',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '04: user override takes priority over participated thread',
    thread: {
      accountEmail: ACCOUNT_EMAIL,
      subject: 'Support Ticket #901',
      messages: [
        msg({
          fromAddr: 'support@vendor.example',
          subject: 'Support Ticket #901',
          headers: { 'auto-submitted': 'auto-generated' },
        }),
        msg({
          fromAddr: ACCOUNT_EMAIL,
          subject: 'Re: Support Ticket #901',
          isSent: true,
        }),
      ],
    },
    overrides: [
      { matchKind: 'address', matchValue: 'support@vendor.example', bucket: 'notifications' },
    ],
    expectedBucket: 'notifications',
    expectedSource: 'user',
    expectedWeakSingleSoftSignal: false,
  },

  // --- 2. Sent by me / user participated ---
  {
    name: '05: thread containing only a sent message goes to personal',
    thread: singleMsgThread({
      fromAddr: ACCOUNT_EMAIL,
      fromName: 'Me',
      subject: 'Following up',
      isSent: true,
    }),
    expectedBucket: 'personal',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '06: automated support thread where user replied goes to personal',
    thread: {
      accountEmail: ACCOUNT_EMAIL,
      subject: 'Case #5521',
      messages: [
        msg({
          fromAddr: 'support@cloud.example',
          subject: 'Case #5521',
          headers: {
            'list-unsubscribe': '<mailto:unsub@cloud.example>',
            received: 'from o1.mail.sendgrid.net',
          },
        }),
        msg({
          fromAddr: ACCOUNT_EMAIL,
          subject: 'Re: Case #5521',
          isSent: true,
        }),
      ],
    },
    expectedBucket: 'personal',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '07: message from accountEmail with isSent=false still marks user participation',
    thread: {
      accountEmail: ACCOUNT_EMAIL,
      subject: 'Draft ideas',
      messages: [
        msg({
          fromAddr: 'promo@shop.example',
          subject: '50% off today',
          headers: { 'list-unsubscribe': '<https://shop.example/unsub>' },
        }),
        msg({
          fromAddr: 'ME@EXAMPLE.COM',
          subject: 'Re: 50% off today',
          isSent: false,
        }),
      ],
    },
    expectedBucket: 'personal',
    expectedSource: 'rule',
  },
  {
    name: '08: message from secondary alias in userAddresses marks user participation',
    thread: {
      accountEmail: ACCOUNT_EMAIL,
      userAddresses: ['alias@work.example'],
      subject: 'Contract review',
      messages: [
        msg({
          fromAddr: 'noreply@docusign.example',
          subject: 'Contract review',
          headers: { 'auto-submitted': 'auto-generated' },
        }),
        msg({
          fromAddr: 'alias@work.example',
          subject: 'Re: Contract review',
          isSent: false,
        }),
      ],
    },
    expectedBucket: 'personal',
    expectedSource: 'rule',
  },

  // --- 3. Known human (previously replied to sender) ---
  {
    name: '09: previously replied sender goes to personal',
    thread: singleMsgThread({
      fromAddr: 'anna@studio.example',
      fromName: 'Anna',
      subject: 'Quick check-in',
    }),
    senderStats: { 'anna@studio.example': { userRepliedCount: 3, receivedCount: 5 } },
    expectedBucket: 'personal',
    expectedSource: 'rule',
  },
  {
    name: '10: previously replied sender beats ESP automation header',
    thread: singleMsgThread({
      fromAddr: 'founder@startup.example',
      fromName: 'Founder',
      subject: 'Quarterly investor note',
      headers: {
        'x-mailer': 'HubSpot Mailer',
        'list-unsubscribe': '<https://startup.example/unsub>',
      },
    }),
    senderStats: { 'founder@startup.example': { userRepliedCount: 1, receivedCount: 4 } },
    expectedBucket: 'personal',
    expectedSource: 'rule',
  },
  {
    name: '11: received-only sender (userRepliedCount=0) does NOT bypass automation',
    thread: singleMsgThread({
      fromAddr: 'offers@retail.example',
      fromName: 'Retail',
      subject: 'Weekend Sale: 25% off',
      headers: { 'list-unsubscribe': '<https://retail.example/unsub>' },
    }),
    senderStats: { 'offers@retail.example': { userRepliedCount: 0, receivedCount: 18 } },
    expectedBucket: 'marketing',
    expectedSource: 'header',
  },

  // --- 4. Receipts (English & German) ---
  {
    name: '12: English order confirmation with Auto-Submitted header',
    thread: singleMsgThread({
      fromAddr: 'auto-confirm@shop.example',
      fromName: 'Shop',
      subject: 'Your order #114-882910 has been placed',
      snippet: 'Thank you for shopping with us.',
      headers: { 'auto-submitted': 'auto-generated' },
    }),
    expectedBucket: 'receipts',
    expectedSource: 'header',
  },
  {
    name: '13: Stripe payment receipt beats product notification domain',
    thread: singleMsgThread({
      fromAddr: 'notifications@stripe.com',
      fromName: 'Stripe',
      subject: 'Your receipt from Acme SaaS',
      snippet: 'Amount paid: $29.00',
      headers: {
        'auto-submitted': 'auto-generated',
        received: 'from o3.mail.sendgrid.net',
      },
    }),
    expectedBucket: 'receipts',
    expectedSource: 'header',
  },
  {
    name: '14: Apple invoice beats Apple product notification domain',
    thread: singleMsgThread({
      fromAddr: 'no-reply@email.apple.com',
      fromName: 'Apple',
      subject: 'Your invoice #MKL99201 from Apple',
      headers: { received: 'from mx.sendgrid.net' },
    }),
    expectedBucket: 'receipts',
    expectedSource: 'header',
  },
  {
    name: '15: German Versand (shipment) notification with noreply local-part only',
    thread: singleMsgThread({
      fromAddr: 'noreply@paketdienst.de',
      fromName: 'Paketdienst',
      subject: 'Versand Ihrer Sendung 00340434',
      snippet: 'Ihr Paket ist unterwegs.',
    }),
    expectedBucket: 'receipts',
    expectedSource: 'rule',
  },
  {
    name: '16: German Rechnung (invoice) via Amazon SES',
    thread: singleMsgThread({
      fromAddr: 'billing@stromwerk.de',
      fromName: 'Stromwerk',
      subject: 'Ihre Rechnung für März 2026',
      headers: {
        'return-path': '<0102018f@eu-central-1.amazonses.com>',
      },
    }),
    expectedBucket: 'receipts',
    expectedSource: 'header',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '17: German Bestellung confirmation via Postmark',
    thread: singleMsgThread({
      fromAddr: 'service@buchladen.de',
      fromName: 'Buchladen',
      subject: 'Vielen Dank für Ihre Bestellung',
      headers: {
        received: 'from mta.mtasv.net (postmarkapp.com)',
      },
    }),
    expectedBucket: 'receipts',
    expectedSource: 'header',
  },
  {
    name: '18: German Buchung confirmation via Mailgun',
    thread: singleMsgThread({
      fromAddr: 'reisen@bahn-portal.de',
      fromName: 'Bahn Portal',
      subject: 'Ihre Buchung Berlin -> München',
      headers: {
        received: 'from mail-m72.mailgun.net',
      },
    }),
    expectedBucket: 'receipts',
    expectedSource: 'header',
  },
  {
    name: '19: German Zahlungsbestätigung with List-Unsubscribe',
    thread: singleMsgThread({
      fromAddr: 'info@abo-service.de',
      fromName: 'Abo Service',
      subject: 'Zahlungsbestätigung für Ihr Jahresabo',
      headers: {
        'list-unsubscribe': '<https://abo-service.de/unsub>',
      },
    }),
    expectedBucket: 'receipts',
    expectedSource: 'header',
  },
  {
    name: '20: Airline booking confirmation # via SendGrid',
    thread: singleMsgThread({
      fromAddr: 'itinerary@airline.example',
      fromName: 'Airline',
      subject: 'Flight Confirmation #XJ92KL',
      snippet: 'Departure 09:40 from FRA',
      headers: { 'return-path': '<bounces+442@em.sendgrid.net>' },
    }),
    expectedBucket: 'receipts',
    expectedSource: 'header',
  },
  {
    name: '21: Receipt keyword matched in bodyText with noreply sender',
    thread: singleMsgThread({
      fromAddr: 'no-reply@cloudhost.example',
      fromName: 'CloudHost',
      subject: 'Monthly account statement ready',
      snippet: 'View your document in the dashboard.',
      bodyText: 'Thank you for your payment of $49.00. Your item has shipped.',
    }),
    expectedBucket: 'receipts',
    expectedSource: 'rule',
  },
  {
    name: '22: Hotel booking confirmation beats Gmail CATEGORY_UPDATES',
    thread: singleMsgThread({
      fromAddr: 'reservations@stay.example',
      fromName: 'Stay',
      subject: 'Your hotel booking in Zurich',
      headers: { 'x-gmail-categories': ['CATEGORY_UPDATES'] },
    }),
    expectedBucket: 'receipts',
    expectedSource: 'header',
  },

  // --- 5. Notifications (product domains & 2FA/security) ---
  {
    name: '23: GitHub PR notification with List-Id stays in notifications',
    thread: singleMsgThread({
      fromAddr: 'notifications@github.com',
      fromName: 'Alice (GitHub)',
      subject: 'Re: [acme/app] Add JWZ threading (#42)',
      headers: {
        'list-id': 'acme/app <app.acme.github.com>',
        'list-unsubscribe': '<https://github.com/notifications/unsubscribe>',
        precedence: 'list',
      },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '24: Linear issue notification via Postmark',
    thread: singleMsgThread({
      fromAddr: 'notifications@linear.app',
      fromName: 'Linear',
      subject: 'ENG-128 assigned to you',
      headers: { received: 'from sc-ord-mta1.postmarkapp.com' },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '25: Slack mention notification with Auto-Submitted',
    thread: singleMsgThread({
      fromAddr: 'notification@slack.com',
      fromName: 'Slack',
      subject: 'New direct message from Bob',
      headers: { 'auto-submitted': 'auto-generated' },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '26: Atlassian Jira issue comment on tenant subdomain',
    thread: singleMsgThread({
      fromAddr: 'jira@myteam.atlassian.net',
      fromName: 'Jira',
      subject: '[PROJ-77] Comment added',
      headers: { 'auto-submitted': 'auto-generated' },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '27: Jira.com direct domain notification',
    thread: singleMsgThread({
      fromAddr: 'noreply@jira.com',
      fromName: 'Jira',
      subject: 'Status changed to Done',
    }),
    expectedBucket: 'notifications',
    expectedSource: 'rule',
  },
  {
    name: '28: Notion comment notification via Amazon SES',
    thread: singleMsgThread({
      fromAddr: 'notify@mail.notion.so',
      fromName: 'Notion',
      subject: 'Sarah mentioned you in Q2 Roadmap',
      headers: { received: 'from a8-41.smtp-out.amazonses.com' },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '29: Vercel deployment alert with rule-only signal',
    thread: singleMsgThread({
      fromAddr: 'notifications@vercel.com',
      fromName: 'Vercel',
      subject: 'Production deployment failed for web-app',
    }),
    expectedBucket: 'notifications',
    expectedSource: 'rule',
  },
  {
    name: '30: Sentry error alert with Precedence: bulk',
    thread: singleMsgThread({
      fromAddr: 'noreply@sentry.io',
      fromName: 'Sentry',
      subject: '[prod] TypeError: Cannot read properties of null',
      headers: { precedence: 'bulk' },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '31: Figma design comment via SendGrid',
    thread: singleMsgThread({
      fromAddr: 'no-reply@figma.com',
      fromName: 'Figma',
      subject: 'Leo commented on Mobile Nav',
      headers: { received: 'from o7.sg.sendgrid.net' },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '32: Google Accounts security alert',
    thread: singleMsgThread({
      fromAddr: 'no-reply@accounts.google.com',
      fromName: 'Google',
      subject: 'Critical security alert for your account',
      headers: { 'auto-submitted': 'auto-generated' },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '33: Google Calendar notification',
    thread: singleMsgThread({
      fromAddr: 'calendar-notification@google.com',
      fromName: 'Google Calendar',
      subject: 'Invitation: Architecture Sync @ Thu 14:00',
      headers: { 'auto-submitted': 'auto-generated' },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '34: GitLab pipeline notification with List-Id',
    thread: singleMsgThread({
      fromAddr: 'gitlab@mg.gitlab.com',
      fromName: 'GitLab',
      subject: 'Pipeline #9812 has failed',
      headers: {
        'list-id': '<repo.gitlab.com>',
        'auto-submitted': 'auto-generated',
      },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '35: Cloudflare SSL certificate alert',
    thread: singleMsgThread({
      fromAddr: 'noreply@notify.cloudflare.com',
      fromName: 'Cloudflare',
      subject: 'Certificate renewal notice for example.org',
      headers: { 'auto-submitted': 'auto-generated' },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '36: AWS operational alert on aws.amazon.com',
    thread: singleMsgThread({
      fromAddr: 'no-reply@aws.amazon.com',
      fromName: 'Amazon Web Services',
      subject: 'Scheduled maintenance in eu-central-1',
      headers: { 'auto-submitted': 'auto-generated' },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '37: Stripe webhook failure (non-receipt) lands in notifications',
    thread: singleMsgThread({
      fromAddr: 'notifications@stripe.com',
      fromName: 'Stripe',
      subject: 'Your webhook endpoint is failing',
      headers: { 'auto-submitted': 'auto-generated' },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '38: Generic bank 2FA verification code (rule-only)',
    thread: singleMsgThread({
      fromAddr: 'noreply@mybank.example',
      fromName: 'MyBank',
      subject: 'Your verification code is 819204',
      snippet: 'Enter this one-time code to continue.',
    }),
    expectedBucket: 'notifications',
    expectedSource: 'rule',
  },
  {
    name: '39: Generic app OTP security code via Amazon SES',
    thread: singleMsgThread({
      fromAddr: 'auth@fintech.example',
      fromName: 'FinTech',
      subject: 'Use OTP 553912 to sign in',
      headers: { received: 'from a1-2.smtp-out.amazonses.com' },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '40: Generic app new sign-in login alert via Postmark',
    thread: singleMsgThread({
      fromAddr: 'security@vault.example',
      fromName: 'Vault',
      subject: 'Login alert: New sign-in from macOS',
      headers: { 'return-path': '<pm_bounces@pm-bounces.postmarkapp.com>' },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '41: Generic password reset with noreply local-part',
    thread: singleMsgThread({
      fromAddr: 'no-reply@forum.example',
      fromName: 'Forum',
      subject: 'Password reset instructions',
    }),
    expectedBucket: 'notifications',
    expectedSource: 'rule',
  },
  {
    name: '42: Generic confirm your email with soft role sender (not weak other)',
    thread: singleMsgThread({
      fromAddr: 'hello@newtool.example',
      fromName: 'NewTool',
      subject: 'Please confirm your email address',
    }),
    expectedBucket: 'notifications',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },

  // --- 6. Social platforms ---
  {
    name: '43: LinkedIn connection request with List-Id stays in social',
    thread: singleMsgThread({
      fromAddr: 'invitations@linkedin.com',
      fromName: 'LinkedIn',
      subject: 'Julia wants to connect on LinkedIn',
      headers: {
        'list-id': '<invitations.linkedin.com>',
        'list-unsubscribe': '<https://linkedin.com/e/unsub>',
      },
    }),
    expectedBucket: 'social',
    expectedSource: 'header',
  },
  {
    name: '44: X.com direct message alert',
    thread: singleMsgThread({
      fromAddr: 'notify@x.com',
      fromName: 'X',
      subject: 'You have a new message from @dev',
      headers: { 'auto-submitted': 'auto-generated' },
    }),
    expectedBucket: 'social',
    expectedSource: 'header',
  },
  {
    name: '45: Twitter legacy domain notification',
    thread: singleMsgThread({
      fromAddr: 'info@twitter.com',
      fromName: 'Twitter',
      subject: 'New replies to your post',
      headers: { received: 'from o1.ptr.sendgrid.net' },
    }),
    expectedBucket: 'social',
    expectedSource: 'header',
  },
  {
    name: '46: Facebook comment alert on facebookmail.com',
    thread: singleMsgThread({
      fromAddr: 'notification@facebookmail.com',
      fromName: 'Facebook',
      subject: 'Mark commented on your photo',
      headers: { precedence: 'bulk' },
    }),
    expectedBucket: 'social',
    expectedSource: 'header',
  },
  {
    name: '47: Instagram follower alert (rule-only)',
    thread: singleMsgThread({
      fromAddr: 'no-reply@mail.instagram.com',
      fromName: 'Instagram',
      subject: 'alex started following you',
    }),
    expectedBucket: 'social',
    expectedSource: 'rule',
  },
  {
    name: '48: Reddit thread reply on redditmail.com',
    thread: singleMsgThread({
      fromAddr: 'noreply@redditmail.com',
      fromName: 'Reddit',
      subject: 'u/rustacean replied to your comment',
      headers: { 'list-unsubscribe': '<https://reddit.com/unsub>' },
    }),
    expectedBucket: 'social',
    expectedSource: 'header',
  },
  {
    name: '49: Discord missed messages via Mailgun',
    thread: singleMsgThread({
      fromAddr: 'noreply@discord.com',
      fromName: 'Discord',
      subject: 'You missed 5 messages in #general',
      headers: { received: 'from mxa.mailgun.org' },
    }),
    expectedBucket: 'social',
    expectedSource: 'header',
  },
  {
    name: '50: Meetup event reminder with List-Id',
    thread: singleMsgThread({
      fromAddr: 'info@meetup.com',
      fromName: 'Meetup',
      subject: 'Reminder: Berlin TypeScript Meetup tomorrow',
      headers: { 'list-id': '<events.meetup.com>' },
    }),
    expectedBucket: 'social',
    expectedSource: 'header',
  },
  {
    name: '51: Bluesky / Threads / Quora digest stays in social',
    thread: singleMsgThread({
      fromAddr: 'digest-noreply@quora.com',
      fromName: 'Quora Digest',
      subject: 'Top stories for you today',
      headers: { 'list-unsubscribe': '<https://quora.com/unsub>' },
    }),
    expectedBucket: 'social',
    expectedSource: 'header',
  },
  {
    name: '52: Bluesky notification on bsky.app',
    thread: singleMsgThread({
      fromAddr: 'noreply@bsky.app',
      fromName: 'Bluesky',
      subject: 'Someone reposted your post',
    }),
    expectedBucket: 'social',
    expectedSource: 'rule',
  },
  {
    name: '53: Threads notification on threads.net',
    thread: singleMsgThread({
      fromAddr: 'no-reply@threads.net',
      fromName: 'Threads',
      subject: 'New mention on Threads',
    }),
    expectedBucket: 'social',
    expectedSource: 'rule',
  },

  // --- 7. Newsletters ---
  {
    name: '54: Substack newsletter beats Gmail CATEGORY_PROMOTIONS',
    thread: singleMsgThread({
      fromAddr: 'pragmatic@pragmaticengineer.substack.com',
      fromName: 'The Pragmatic Engineer',
      subject: 'How modern mail clients sync fast',
      headers: {
        'list-unsubscribe': '<https://pragmaticengineer.substack.com/unsub>',
        'list-id': '<pragmaticengineer.substack.com>',
      },
      gmailCategories: ['CATEGORY_PROMOTIONS'],
    }),
    expectedBucket: 'newsletters',
    expectedSource: 'header',
  },
  {
    name: '55: Beehiiv newsletter with List-Unsubscribe',
    thread: singleMsgThread({
      fromAddr: 'daily@mail.beehiiv.com',
      fromName: 'AI Briefing',
      subject: 'Today in engineering',
      headers: { 'list-unsubscribe': '<https://mail.beehiiv.com/unsub>' },
    }),
    expectedBucket: 'newsletters',
    expectedSource: 'header',
  },
  {
    name: '56: Buttondown newsletter',
    thread: singleMsgThread({
      fromAddr: 'author@notes.buttondown.email',
      fromName: 'Notes',
      subject: 'Essays on distributed systems',
      headers: { 'list-unsubscribe': '<https://buttondown.email/unsub>' },
    }),
    expectedBucket: 'newsletters',
    expectedSource: 'header',
  },
  {
    name: '57: Ghost publication via Mailgun',
    thread: singleMsgThread({
      fromAddr: 'noreply@editorial.ghost.io',
      fromName: 'Editorial',
      subject: 'Sunday Essay #14',
      headers: { received: 'from mail-c1.mailgun.net' },
    }),
    expectedBucket: 'newsletters',
    expectedSource: 'header',
  },
  {
    name: '58: ConvertKit newsletter',
    thread: singleMsgThread({
      fromAddr: 'creator@mail.convertkit.com',
      fromName: 'Creator',
      subject: 'Three lessons from shipping v1',
      headers: { 'list-unsubscribe': '<https://convertkit.com/unsub>' },
    }),
    expectedBucket: 'newsletters',
    expectedSource: 'header',
  },
  {
    name: '59: Medium Daily Digest',
    thread: singleMsgThread({
      fromAddr: 'noreply@medium.com',
      fromName: 'Medium Daily Digest',
      subject: 'Stories for you',
      headers: { 'list-unsubscribe': '<https://medium.com/unsub>' },
    }),
    expectedBucket: 'newsletters',
    expectedSource: 'header',
  },
  {
    name: '60: Custom domain mailing list with List-Id header',
    thread: singleMsgThread({
      fromAddr: 'announce@sqlite-users.example',
      fromName: 'SQLite Users',
      subject: 'Release notes for 3.50',
      headers: { 'list-id': 'SQLite Users <users.sqlite-users.example>' },
    }),
    expectedBucket: 'newsletters',
    expectedSource: 'header',
  },
  {
    name: '61: Custom domain Weekly Roundup with soft role sender',
    thread: singleMsgThread({
      fromAddr: 'team@indiehackers.example',
      fromName: 'Indie Team',
      subject: 'Your Weekly Roundup of launches',
    }),
    expectedBucket: 'newsletters',
    expectedSource: 'rule',
  },
  {
    name: '62: Custom domain Newsletter via Customer.io ESP',
    thread: singleMsgThread({
      fromAddr: 'editorial@devcraft.example',
      fromName: 'DevCraft Newsletter',
      subject: 'Issue #88',
      headers: {
        'return-path': '<bounces@customeriomail.com>',
      },
    }),
    expectedBucket: 'newsletters',
    expectedSource: 'header',
  },

  // --- 8. Gmail categories fallback ---
  {
    name: '63: Gmail CATEGORY_PROMOTIONS maps to marketing',
    thread: singleMsgThread({
      fromAddr: 'hello@brand.example',
      fromName: 'Brand',
      subject: 'A note from our designers',
      gmailCategories: ['CATEGORY_PROMOTIONS'],
    }),
    expectedBucket: 'marketing',
    expectedSource: 'header',
  },
  {
    name: '64: Gmail CATEGORY_SOCIAL via x-gmail-categories header maps to social',
    thread: singleMsgThread({
      fromAddr: 'ping@newcommunity.example',
      fromName: 'NewCommunity',
      subject: 'Someone waved at you',
      headers: { 'x-gmail-categories': ['CATEGORY_SOCIAL'] },
    }),
    expectedBucket: 'social',
    expectedSource: 'header',
  },
  {
    name: '65: Gmail CATEGORY_UPDATES via x-gmail-categories header maps to notifications',
    thread: singleMsgThread({
      fromAddr: 'alerts@utility.example',
      fromName: 'City Water',
      subject: 'Meter reading scheduled for Friday',
      headers: { 'x-gmail-categories': 'CATEGORY_UPDATES' },
    }),
    expectedBucket: 'notifications',
    expectedSource: 'header',
  },
  {
    name: '66: Gmail CATEGORY_FORUMS maps to newsletters',
    thread: singleMsgThread({
      fromAddr: 'discuss@opensource.example',
      fromName: 'OSS Forum',
      subject: 'RFC: New plugin hooks',
      gmailCategories: ['CATEGORY_FORUMS'],
    }),
    expectedBucket: 'newsletters',
    expectedSource: 'header',
  },

  // --- 9. Marketing (promotional content & Marketing ESP + List-Unsubscribe) ---
  {
    name: '67: Klaviyo ESP + List-Unsubscribe with neutral subject -> marketing',
    thread: singleMsgThread({
      fromAddr: 'care@roastery.example',
      fromName: 'Roastery',
      subject: 'Our Autumn Espresso Blend',
      headers: {
        'list-unsubscribe': '<https://roastery.example/unsub>',
        received: 'from d1.shared.klaviyomail.com',
      },
    }),
    expectedBucket: 'marketing',
    expectedSource: 'header',
  },
  {
    name: '68: Braze (appboy) ESP + List-Unsubscribe -> marketing',
    thread: singleMsgThread({
      fromAddr: 'updates@fitnessapp.example',
      fromName: 'FitnessApp',
      subject: 'Ready for your next run?',
      headers: {
        'list-unsubscribe': '<https://fitnessapp.example/unsub>',
        'return-path': '<bounces@mail.appboy.com>',
      },
    }),
    expectedBucket: 'marketing',
    expectedSource: 'header',
  },
  {
    name: '69: Mailchimp (mcsv.net) ESP + List-Unsubscribe -> marketing',
    thread: singleMsgThread({
      fromAddr: 'studio@ceramics.example',
      fromName: 'Ceramics Studio',
      subject: 'Fresh from the kiln',
      headers: {
        'list-unsubscribe': '<https://ceramics.example/unsub>',
        received: 'from mail144.atl21.mcsv.net',
      },
    }),
    expectedBucket: 'marketing',
    expectedSource: 'header',
  },
  {
    name: '70: HubSpot ESP + List-Unsubscribe -> marketing',
    thread: singleMsgThread({
      fromAddr: 'growth@b2b.example',
      fromName: 'B2B Cloud',
      subject: 'How Acme scaled to 1M users',
      headers: {
        'list-unsubscribe': '<https://b2b.example/unsub>',
        'x-mailer': 'hs-email-v2',
      },
    }),
    expectedBucket: 'marketing',
    expectedSource: 'header',
  },
  {
    name: '71: Salesforce MC (exacttarget) + List-Unsubscribe -> marketing',
    thread: singleMsgThread({
      fromAddr: 'loyalty@hotelchain.example',
      fromName: 'Hotel Chain',
      subject: 'Explore our new destinations',
      headers: {
        'list-unsubscribe': '<https://hotelchain.example/unsub>',
        received: 'from mta.exacttarget.com',
      },
    }),
    expectedBucket: 'marketing',
    expectedSource: 'header',
  },
  {
    name: '72: Promotional % off subject with role sender only -> marketing (rule)',
    thread: singleMsgThread({
      fromAddr: 'info@sneakers.example',
      fromName: 'Sneakers',
      subject: 'Flash Sale: 30% off everything',
    }),
    expectedBucket: 'marketing',
    expectedSource: 'rule',
  },
  {
    name: '73: Save $50 coupon in snippet via SendGrid -> marketing (header)',
    thread: singleMsgThread({
      fromAddr: 'deals@travel.example',
      fromName: 'Travel',
      subject: 'Summer escapes',
      snippet: 'Save $50 when you apply coupon SUMMER50 at checkout.',
      headers: { received: 'from o9.mail.sendgrid.net' },
    }),
    expectedBucket: 'marketing',
    expectedSource: 'header',
  },
  {
    name: '74: Webinar & free trial promo with team@ sender -> marketing (rule)',
    thread: singleMsgThread({
      fromAddr: 'team@analytics.example',
      fromName: 'Analytics Team',
      subject: 'Join our live webinar and start your free trial',
    }),
    expectedBucket: 'marketing',
    expectedSource: 'rule',
  },

  // --- 10. Other automated & weakSingleSoftSignal ---
  {
    name: '75: Single soft role sender (hello@) with neutral subject -> other + weakSingleSoftSignal',
    thread: singleMsgThread({
      fromAddr: 'hello@smallagency.example',
      fromName: 'Small Agency',
      subject: 'Quick question about your brief',
      snippet: 'Would love to chat this week.',
    }),
    expectedBucket: 'other',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: true,
  },
  {
    name: '76: Single soft ESP signal (SendGrid only, no unsubscribe) -> other + weakSingleSoftSignal',
    thread: singleMsgThread({
      fromAddr: 'claire@boutique.example',
      fromName: 'Claire',
      subject: 'Following up on our call',
      headers: {
        received: 'from o2.ptr123.sendgrid.net',
      },
    }),
    expectedBucket: 'other',
    expectedSource: 'header',
    expectedWeakSingleSoftSignal: true,
  },
  {
    name: '77: Two soft signals (support@ + SendGrid) -> other, weakSingleSoftSignal=false',
    thread: singleMsgThread({
      fromAddr: 'support@saas.example',
      fromName: 'SaaS Support',
      subject: 'Update on your inquiry',
      headers: {
        received: 'from o2.ptr123.sendgrid.net',
      },
    }),
    expectedBucket: 'other',
    expectedSource: 'header',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '78: Hard noreply@ with neutral subject -> other, weakSingleSoftSignal=false',
    thread: singleMsgThread({
      fromAddr: 'no-reply@registry.example',
      fromName: 'Registry',
      subject: 'Annual terms of service update',
    }),
    expectedBucket: 'other',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '79: Out-of-office Auto-Submitted: auto-replied -> other, weakSingleSoftSignal=false',
    thread: singleMsgThread({
      fromAddr: 'thomas@partner.example',
      fromName: 'Thomas',
      subject: 'Out of office until Monday',
      headers: { 'auto-submitted': 'auto-replied' },
    }),
    expectedBucket: 'other',
    expectedSource: 'header',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '80: Mailer-Daemon delivery failure bounce -> other (rule)',
    thread: singleMsgThread({
      fromAddr: 'mailer-daemon@mx.example',
      fromName: 'Mail Delivery Subsystem',
      subject: 'Delivery Status Notification (Failure)',
    }),
    expectedBucket: 'other',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },

  // --- 11. Plain unknown human -> personal ---
  {
    name: '81: Plain mail from unknown human goes to personal',
    thread: singleMsgThread({
      fromAddr: 'maria.schmidt@berlin-design.de',
      fromName: 'Maria Schmidt',
      subject: 'Coffee next Tuesday?',
      snippet: 'Hey, are you free around 3pm?',
      headers: {
        'message-id': '<abc123@berlin-design.de>',
        date: 'Fri, 18 Dec 2026 10:15:00 +0100',
      },
    }),
    expectedBucket: 'personal',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '82: Unknown human mentioning invoice/sale with zero automation signals stays personal',
    thread: singleMsgThread({
      fromAddr: 'lukas@freelancer.de',
      fromName: 'Lukas',
      subject: 'Quick question about the invoice and garage sale',
      snippet: 'Can we grab 50% off lunch after?',
    }),
    expectedBucket: 'personal',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '83: Unknown human with Auto-Submitted: no and CATEGORY_PERSONAL stays personal',
    thread: singleMsgThread({
      fromAddr: 'elena@university.edu',
      fromName: 'Elena',
      subject: 'Paper feedback',
      headers: { 'auto-submitted': 'no' },
      gmailCategories: ['CATEGORY_PERSONAL'],
    }),
    expectedBucket: 'personal',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '84: Unknown human with Precedence: first-class stays personal',
    thread: singleMsgThread({
      fromAddr: 'david@consulting.example',
      fromName: 'David',
      subject: 'Notes from our workshop',
      headers: { precedence: 'first-class' },
    }),
    expectedBucket: 'personal',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '85: Order confirmation from orders@ without List-Unsubscribe lands in receipts',
    thread: singleMsgThread({
      fromAddr: 'orders@boutique-shop.example',
      fromName: 'Boutique Shop',
      subject: 'Order Confirmation #98214',
      snippet: 'Thank you for your order! We are preparing your items.',
    }),
    expectedBucket: 'receipts',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '86: German Versandbestätigung from shop@ without bulk headers lands in receipts',
    thread: singleMsgThread({
      fromAddr: 'shop@kaffee-roesterei.example',
      fromName: 'Kaffee Rösterei',
      subject: 'Versandbestätigung zu deiner Bestellung #44120',
      snippet: 'Dein Paket ist unterwegs. Sendungsverfolgung folgt.',
    }),
    expectedBucket: 'receipts',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '87: DHL parcel tracking notification lands in receipts',
    thread: singleMsgThread({
      fromAddr: 'paket@dhl.de',
      fromName: 'DHL Paket',
      subject: 'Ihr Paket kommt voraussichtlich morgen',
      snippet: 'Sendungsnummer 00340434161094042557',
    }),
    expectedBucket: 'receipts',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '88: Transactional Bestellbestätigung from custom sender address lands in receipts',
    thread: singleMsgThread({
      fromAddr: 'hallo@kleiner-laden.example',
      fromName: 'Kleiner Laden',
      subject: 'Bestellbestätigung Nr. 2026-881',
      snippet: 'Vielen Dank für deine Bestellung.',
    }),
    expectedBucket: 'receipts',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '89: do-not-reply@ tracking email lands in receipts',
    thread: singleMsgThread({
      fromAddr: 'do-not-reply@storefront.example',
      fromName: 'Storefront',
      subject: 'Track your shipment',
      snippet: 'Your package is out for delivery today.',
    }),
    expectedBucket: 'receipts',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '90: Real human replying about an order stays personal when previously replied to',
    thread: singleMsgThread({
      fromAddr: 'lisa@supplier.example',
      fromName: 'Lisa',
      subject: 'Order Confirmation #102 — quick question on sizing',
    }),
    senderStats: { 'lisa@supplier.example': { userRepliedCount: 1, receivedCount: 2 } },
    expectedBucket: 'personal',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  // --- Real German & English mailbox regression fixtures ---
  {
    name: '91: Zazzle German Einmal-Code OTP goes to notifications',
    thread: singleMsgThread({
      fromAddr: 'zazzle@zazzle.de',
      fromName: 'Zazzle',
      subject: 'Einmal-Code zur Überprüfung Deines Kontos',
      snippet: 'Hier ist dein Code zur Verifizierung.',
    }),
    expectedBucket: 'notifications',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '92: German shop Hermes parcel update goes to receipts',
    thread: singleMsgThread({
      fromAddr: 'shop@der-porzellan-laden.de',
      fromName: 'Der-Porzellan-Laden',
      subject: 'Dein Hermes Paket kommt bald an',
      snippet: 'Hallo Patrick, deine Bestellung ist unterwegs.',
    }),
    expectedBucket: 'receipts',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '93: German shop invoice email goes to receipts',
    thread: singleMsgThread({
      fromAddr: 'shop@der-porzellan-laden.de',
      fromName: 'Der-Porzellan-Laden',
      subject: 'Ihre Rechnung über EUR 148,50',
      snippet: 'Vielen Dank für Ihren Einkauf.',
    }),
    expectedBucket: 'receipts',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '94: MILES Mobility invoice goes to receipts',
    thread: singleMsgThread({
      fromAddr: 'hello@miles-mobility.com',
      fromName: 'MILES Mobility',
      subject: 'Your invoice from MILES',
      snippet: 'Hello Patrick, please find your ride invoice attached.',
    }),
    expectedBucket: 'receipts',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '95: vertrieb@faz.de F.A.Z.-Rechnung goes to receipts',
    thread: singleMsgThread({
      fromAddr: 'vertrieb@faz.de',
      fromName: 'vertrieb@faz.de',
      subject: 'Ihre F.A.Z.-Rechnung 202612345',
      snippet: 'Sehr geehrte Kundin, sehr geehrter Kunde, anbei Ihre Rechnung.',
    }),
    expectedBucket: 'receipts',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '96: DHL Zustellung with List-Id header goes to receipts, not newsletters',
    thread: singleMsgThread({
      fromAddr: 'info@dhl.de',
      fromName: 'DHL Paket',
      subject: 'DHL Zustellung: Ihre Sendung wurde im Briefkasten zugestellt',
      headers: {
        'list-id': '<parcel-notify.dhl.de>',
        'list-unsubscribe': '<mailto:unsub@dhl.de>',
      },
    }),
    expectedBucket: 'receipts',
    expectedSource: 'header',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '97: REFORM review request with List-Id goes to marketing, not newsletters',
    thread: singleMsgThread({
      fromAddr: 'hello@reformcph.com',
      fromName: 'REFORM®',
      subject: 'We would love for you to share your thoughts about your order',
      headers: {
        'list-id': '<reviews.reformcph.com>',
        'list-unsubscribe': '<https://reformcph.com/unsub>',
      },
    }),
    expectedBucket: 'marketing',
    expectedSource: 'header',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '98: RIEDEL Vermietung Neue Immobilie alert goes to marketing',
    thread: singleMsgThread({
      fromAddr: 'vermietung@riedel-immobilien.de',
      fromName: 'RIEDEL Vermietung',
      subject: 'Neue Immobilie für Sie in München: 3-Zimmer-Wohnung',
      snippet: 'Passend zu Ihrem Suchauftrag.',
    }),
    expectedBucket: 'marketing',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '99: WordPress automated update email goes to notifications',
    thread: singleMsgThread({
      fromAddr: 'wordpress@myblog.de',
      fromName: 'WordPress',
      subject: '[MyBlog] Deine Website wurde auf WordPress 6.9 aktualisiert',
      snippet: 'Hallo! Deine Website wurde automatisch aktualisiert.',
    }),
    expectedBucket: 'notifications',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '100: Chess.com account activation email goes to notifications',
    thread: singleMsgThread({
      fromAddr: 'hello@chess.com',
      fromName: 'Chess.com',
      subject: 'Activate Your Chess.com Account!',
      snippet: 'Click below to confirm your email address.',
    }),
    expectedBucket: 'notifications',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '101: ImmoScout24 alphanumeric Rechnung goes to receipts',
    thread: singleMsgThread({
      fromAddr: 'service@immobilienscout24.de',
      fromName: 'ImmoScout24',
      subject: 'Rechnung 143R2612254904 vom 08.12.2026 zur Kundennummer 999',
      snippet: 'Guten Tag, anbei erhalten Sie Ihre Rechnung 143R2612254904 in Höhe von 34,99 Euro.',
    }),
    expectedBucket: 'receipts',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '102: BMW Museum Shop Bestellung wurde ausgeliefert goes to receipts',
    thread: singleMsgThread({
      fromAddr: 'kundendienst@bmw-museum-shop.de',
      fromName: 'BMW Museum Shop',
      subject: 'Bestellung bei BMW Museum Shop wurde ausgeliefert',
      snippet: 'Sehr geehrter Herr Patrick Lovric, der Lieferstatus für Ihre Bestellung...',
    }),
    expectedBucket: 'receipts',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
  {
    name: '103: Mit Google reservieren German reservation goes to receipts',
    thread: singleMsgThread({
      fromAddr: 'reserve-noreply@google.com',
      fromName: 'Mit Google reservieren',
      subject: 'Deine Reservierung bei Crumbs & Kisses wurde geändert',
      snippet: 'Your class is booked Crumbs & Kisses Reservierung',
    }),
    expectedBucket: 'receipts',
    expectedSource: 'rule',
    expectedWeakSingleSoftSignal: false,
  },
];

describe('extractDomain', () => {
  it('extracts lowercase domain from plain and angle-bracketed emails', () => {
    expect(extractDomain('Alice@Example.COM')).toBe('example.com');
    expect(extractDomain('Alice <alice@Sub.Domain.Org>')).toBe('sub.domain.org');
    expect(extractDomain('invalid-email')).toBe('');
    expect(extractDomain('')).toBe('');
  });

  it('unwraps Apple Hide My Email relay addresses to the original sender domain', () => {
    expect(
      extractDomain(
        'The Pragmatic Engineer <pragmaticengineer+deepdives_at_substack_com_5xr9sswykc8802_be1c174e@icloud.com>',
      ),
    ).toBe('substack.com');
    // Ordinary iCloud addresses stay icloud.com
    expect(extractDomain('friend@icloud.com')).toBe('icloud.com');
  });

  it('classifies Hide My Email Substack newsletters as newsletters even when essay body mentions invoice or delivered', () => {
    const result = classify(
      {
        accountEmail: 'pat@example.com',
        subject: 'The Pragmatic Engineer essay challenge: category winners (Part 2)',
        messages: [
          {
            fromAddr:
              'pragmaticengineer+deepdives_at_substack_com_5xr9sswykc8802_be1c174e@icloud.com',
            fromName: 'The Pragmatic Engineer',
            subject: 'The Pragmatic Engineer essay challenge: category winners (Part 2)',
            snippet: 'Building software factories, organizational change from the inside',
            bodyText:
              'Start-ups and scale-ups delivered great essays on continuous delivery and invoice automation.',
            headers: {
              'list-unsubscribe': '<https://substack.com/unsubscribe>',
            },
            isSent: false,
          },
        ],
      },
      {},
      [],
    );
    expect(result.bucket).toBe('newsletters');
  });
});

describe('Stack Mail deterministic classifier', () => {
  it('includes at least 65 realistic header fixtures', () => {
    expect(FIXTURES.length).toBeGreaterThanOrEqual(65);
  });

  for (const fixture of FIXTURES) {
    it(fixture.name, () => {
      const result = classify(fixture.thread, fixture.senderStats ?? {}, fixture.overrides ?? []);
      expect(result.bucket).toBe(fixture.expectedBucket);
      expect(result.source).toBe(fixture.expectedSource);
      expect(result.reasons.length).toBeGreaterThan(0);
      if (fixture.expectedWeakSingleSoftSignal !== undefined) {
        expect(result.weakSingleSoftSignal).toBe(fixture.expectedWeakSingleSoftSignal);
      }
    });
  }
});
