/* Firebase Cloud Messaging service worker (scope: /) */
/* global importScripts, firebase */

importScripts('/js/firebase-app.js');
importScripts('/js/firebase-messaging.js');

firebase.initializeApp({
  apiKey: 'AIzaSyDs4dpNyeU1u-SY5lU0qCgGrOSeRBLqLiE',
  authDomain: 'notification-3ae98.firebaseapp.com',
  projectId: 'notification-3ae98',
  storageBucket: 'notification-3ae98.firebasestorage.app',
  messagingSenderId: '1044165231953',
  appId: '1:1044165231953:web:a17cc6638cdce72cdabf70',
  measurementId: 'G-K83S995J6B',
});

try {
  const messaging = firebase.messaging();
  messaging.onBackgroundMessage(function (payload) {
    const data = (payload && payload.notification) || (payload && payload.data) || {};
    const title = data.title || 'Notification';
    const options = {
      body: data.body || '',
      icon: data.icon || '/public/img/logo.png',
      data: payload && payload.data,
    };
    self.registration.showNotification(title, options);
  });
} catch (err) {
  // Messaging unavailable in this browser/context — keep SW alive for registration.
}

self.addEventListener('install', function (event) {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});
