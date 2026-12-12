// Compatibility aliases: the seller pages keep their existing call sites,
// while the shared js/notifications.js owns the actual dropdown behaviour.
(function () {
    'use strict';

    window.loadSellerNotifications = function () {
        return window.Notifications.load();
    };

    window.markSellerNotificationsRead = function () {
        return window.Notifications.markAll();
    };
})();
