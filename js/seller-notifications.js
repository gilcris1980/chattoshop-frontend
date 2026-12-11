// Seller notification dropdown. Uses the existing authenticated
// /api/notifications endpoints; records are scoped by the API to the
// authenticated seller, never by frontend filtering.
(function () {
    'use strict';

    let markingInProgress = false;
    let lastUnreadCount = null;

    const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
    })[char]);

    const badge = () => document.getElementById('notif-badge');
    const list = () => document.getElementById('notifications-list');
    const markButton = () => document.getElementById('mark-all-read-btn');

    function updateBadge(count) {
        const el = badge();
        if (!el) return;

        if (count > 0) {
            el.textContent = count > 9 ? '9+' : String(count);
            el.classList.remove('hidden');
            el.classList.remove('badge-pulse');
            void el.offsetWidth;
            el.classList.add('badge-pulse');
        } else {
            el.textContent = '0';
            el.classList.add('hidden');
        }
    }

    function updateMarkButton(count) {
        lastUnreadCount = count;
        const button = markButton();
        if (!button) return;

        const disabled = count === 0;
        button.disabled = disabled;
        button.classList.toggle('opacity-50', disabled);
        button.classList.toggle('cursor-not-allowed', disabled);
    }

    function feedback(message, isError) {
        const button = markButton();
        if (!button) return;

        button.textContent = message;
        button.classList.toggle('text-red-400', !!isError);
        button.classList.toggle('text-green-300', !isError);

        setTimeout(() => {
            button.textContent = 'Mark all as read';
            button.classList.remove('text-red-400', 'text-green-300');
            updateMarkButton(lastUnreadCount ?? 1);
        }, 2500);
    }

    function getNotifIcon(type) {
        const icons = {
            order_status: 'fa-shopping-bag',
            order_update: 'fa-truck',
            order_completed: 'fa-check-circle',
            order_shipped: 'fa-shipping-fast',
            payment: 'fa-credit-card',
            system: 'fa-cog',
        };
        return icons[type] || 'fa-bell';
    }

    function getNotifTitle(type, fallback) {
        const titles = {
            order_status: 'Order Update',
            order_update: 'Order Update',
            order_completed: 'Order Completed',
            order_shipped: 'Order Shipped',
            payment: 'Payment Update',
            system: 'System Notice',
        };
        return titles[type] || fallback || 'Notification';
    }

    function parseOrderRef(message) {
        const match = message && message.match(/^(Order\s+#\d+)[:\s]\s*(.*)/);
        if (match) {
            return { orderRef: match[1], description: match[2] };
        }
        return { orderRef: null, description: message || '' };
    }

    function timeAgo(dateStr) {
        if (!dateStr) return '';
        const date = new Date(dateStr);
        if (isNaN(date.getTime())) return '';

        const seconds = Math.floor((new Date() - date) / 1000);
        if (seconds < 5) return 'Just now';
        if (seconds < 60) return seconds + 's ago';
        const minutes = Math.floor(seconds / 60);
        if (minutes === 1) return '1 min ago';
        if (minutes < 60) return minutes + ' mins ago';
        const hours = Math.floor(minutes / 60);
        if (hours === 1) return '1 hour ago';
        if (hours < 24) return hours + ' hours ago';
        const days = Math.floor(hours / 24);
        if (days === 1) return '1 day ago';
        if (days < 30) return days + ' days ago';
        return date.toLocaleDateString();
    }

    function renderNotification(notification) {
        const type = notification.type || 'order';
        const icon = getNotifIcon(type);
        const title = escapeHtml(getNotifTitle(type, notification.title));
        const { orderRef, description } = parseOrderRef(notification.message || '');
        const isRead = Boolean(notification.is_read);

        return `
            <div class="px-4 py-3 border-b border-gray-100 hover:bg-indigo-50 transition duration-150 ease-in-out">
                <div class="flex gap-3">
                    <div class="flex-shrink-0 w-8 h-8 bg-indigo-100 rounded-full flex items-center justify-center">
                        <i class="fas ${icon} text-indigo-600 text-sm"></i>
                    </div>
                    <div class="flex-1 min-w-0">
                        <div class="flex items-start justify-between gap-2">
                            <p class="font-semibold text-sm text-gray-800 truncate">${title}</p>
                            ${!isRead ? `<span class="flex-shrink-0 w-2 h-2 bg-blue-500 rounded-full mt-1.5"></span>` : ''}
                        </div>
                        ${orderRef ? `<p class="text-xs font-medium text-indigo-600 mt-0.5">${escapeHtml(orderRef)}</p>` : ''}
                        <p class="text-sm text-gray-600 mt-0.5 leading-snug">${escapeHtml(description)}</p>
                        <p class="text-xs text-gray-400 mt-1">${escapeHtml(timeAgo(notification.created_at))}</p>
                    </div>
                </div>
            </div>
        `;
    }

    async function loadSellerNotifications() {
        const container = list();
        if (!container || typeof api === 'undefined') return;

        try {
            const [response, countData] = await Promise.all([
                api.get('/notifications'),
                api.get('/notifications/unread-count'),
            ]);

            const notifications = Array.isArray(response) ? response : (response && response.data) || [];
            const unreadCount = Number(countData && countData.unread_count) || 0;

            updateBadge(unreadCount);

            if (notifications.length === 0) {
                container.innerHTML = `
                    <div class="p-4 text-center text-gray-500">
                        No notifications
                    </div>
                `;
            } else {
                container.innerHTML = notifications.map(renderNotification).join('');
            }

            updateMarkButton(unreadCount);
        } catch (error) {
            console.error('Failed to load seller notifications:', error);
            // Do not show an empty state or clear the badge on an API failure.
            container.innerHTML = `
                <div class="p-4 text-center text-red-400">
                    Unable to load notifications. Please try again.
                </div>
            `;
        }
    }

    async function markSellerNotificationsRead() {
        if (markingInProgress) return;
        if (lastUnreadCount === 0) {
            feedback('No unread notifications', false);
            return;
        }

        const button = markButton();
        markingInProgress = true;
        if (button) {
            button.disabled = true;
            button.textContent = 'Marking...';
        }

        try {
            await api.markNotificationsRead();
            await loadSellerNotifications();
            feedback('All notifications marked as read', false);
        } catch (error) {
            console.error('Failed to mark seller notifications as read:', error);
            // Leave the existing list and badge untouched so unread state is preserved.
            feedback('Could not mark as read. Please try again.', true);
            if (button) button.disabled = false;
        } finally {
            markingInProgress = false;
        }
    }

    window.loadSellerNotifications = loadSellerNotifications;
    window.markSellerNotificationsRead = markSellerNotificationsRead;
})();
