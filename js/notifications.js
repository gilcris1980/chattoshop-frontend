// Shared notification dropdown for every ChattoShop page with a bell.
// Notifications are scoped by the API to the authenticated user; this module
// only renders/links the records it receives and never filters by role.
(function () {
    'use strict';

    const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
    })[char]);

    // Only a numeric order id written by our own backend is ever linked.
    // Historical messages keep rendering; unrecognised text is never a link.
    function parseOrderRef(message) {
        const text = String(message || '');
        const canonical = text.match(/^Order\s+#(\d+)\s*:\s*(.*)$/i);
        if (canonical) {
            return { orderRef: 'Order #' + canonical[1], orderId: canonical[1], description: canonical[2] || '' };
        }
        const legacy = text.match(/^(?:You have a new |Your )?order\s+#(\d+)\b(.*)$/i);
        if (legacy) {
            return { orderRef: 'Order #' + legacy[1], orderId: legacy[1], description: text };
        }
        return { orderRef: null, orderId: null, description: text };
    }

    function getIcon(type) {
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

    function getTitle(type, fallback) {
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

    const dropdown = () => document.getElementById('notification-dropdown');
    const list = () => document.getElementById('notifications-list');
    const badge = () => document.getElementById('notif-badge');
    const markButton = () => document.getElementById('mark-all-read-btn');

    let loadPromise = null;
    let markingInProgress = false;
    let lastUnreadCount = null;

    // Automatic badge refresh state.
    let pollTimer = null;
    const pollInterval = 5000; // ~5 seconds
    let countRequest = null;
    let countRequestSeq = 0;
    const markingIds = new Set(); // prevents duplicate mark-as-read requests

    function isAuthenticated() {
        return typeof api === 'object' && typeof api.getToken === 'function' && !!api.getToken();
    }

    function isDocumentVisible() {
        return typeof document !== 'undefined' && document.visibilityState === 'visible';
    }

    function stopPolling() {
        if (pollTimer) {
            clearTimeout(pollTimer);
            pollTimer = null;
        }
    }

    function scheduleNextPoll() {
        stopPolling();
        if (!isAuthenticated() || !isDocumentVisible()) {
            return; // paused while hidden or logged out; resumed on visibility/auth
        }
        pollTimer = setTimeout(() => {
            pollTimer = null;
            refreshUnreadCount().then(() => {
                scheduleNextPoll();
            }).catch(() => {
                // Keep polling despite temporary API failures.
                scheduleNextPoll();
            });
        }, pollInterval);
    }

    function startPolling() {
        stopPolling();
        if (isAuthenticated() && isDocumentVisible()) {
            scheduleNextPoll();
        }
    }

    /**
     * Lightweight unread-count refresh used by polling and by mark-as-read
     * reconciliation. Never resets the badge to zero on failure.
     */
    function refreshUnreadCount() {
        if (!isAuthenticated()) return Promise.resolve();
        if (countRequest) return countRequest; // prevent overlapping requests

        const seq = ++countRequestSeq;
        countRequest = api.get('/notifications/unread-count')
            .then((data) => {
                if (seq !== countRequestSeq) return; // ignore stale responses
                const unread = Number(data && data.unread_count) || 0;
                const previous = lastUnreadCount ?? 0;
                setBadge(unread);
                setMarkButton(unread);
                const el = dropdown();
                // Refresh the list when the dropdown is open and new notifications arrive.
                if (el && !el.classList.contains('hidden') && unread !== previous) {
                    load();
                }
            })
            .catch((error) => {
                if (seq !== countRequestSeq) return; // ignore stale responses
                // API failure: keep the existing badge; do not reset to zero.
                console.error('Failed to refresh unread count:', error);
            })
            .finally(() => {
                if (seq === countRequestSeq) {
                    countRequest = null;
                }
            });
        return countRequest;
    }

    function handleVisibilityChange() {
        if (isDocumentVisible()) {
            // Refresh immediately when returning to the page, then resume polling.
            refreshUnreadCount();
            startPolling();
        } else {
            stopPolling(); // pause polling while the page is hidden
        }
    }

    function markRowRead(row) {
        if (!row) return;
        row.dataset.isRead = 'true';
        row.classList.replace('border-indigo-100', 'border-gray-100');
        row.classList.remove('bg-indigo-50/60');
        const dot = row.querySelector('.bg-indigo-600');
        if (dot) dot.remove();
    }

    function setBadge(count) {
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

    function setMarkButton(count) {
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
        button.classList.toggle('text-red-600', !!isError);
        button.classList.toggle('text-indigo-600', !isError);
        setTimeout(() => {
            button.textContent = 'Mark all as read';
            button.classList.remove('text-red-600');
            button.classList.add('text-indigo-600');
            setMarkButton(lastUnreadCount ?? 1);
        }, 2500);
    }

    function render(notification) {
        const type = notification.type || 'order';
        const title = escapeHtml(getTitle(type, notification.title));
        const { orderRef, orderId, description } = parseOrderRef(notification.message || '');
        const isRead = Boolean(notification.is_read);
        const safeId = /^\d+$/.test(orderId || '') ? orderId : null;
        const safeNotificationId = /^\d+$/.test(notification.id || '') ? notification.id : null;
        const rowClass = isRead
            ? 'border-b border-gray-100 px-3 py-2.5'
            : 'border-b border-indigo-100 bg-indigo-50/60 px-3 py-2.5';

        return `
            <div class="${rowClass}">
                <div ${safeId
                    ? `data-order-id="${safeId}" data-notification-id="${safeNotificationId || ''}" data-is-read="${isRead}" role="button" tabindex="0" class="-mx-1 flex cursor-pointer gap-2.5 rounded-md p-1 hover:bg-indigo-50 focus:outline-none focus:ring-1 focus:ring-indigo-400"`
                    : 'class="-mx-1 flex gap-2.5 p-1"'}>
                    <div class="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-indigo-100">
                        <i class="fas ${getIcon(type)} text-indigo-600 text-xs"></i>
                    </div>
                    <div class="min-w-0 flex-1">
                        <div class="flex items-start justify-between gap-2">
                            <p class="break-words text-sm font-semibold text-gray-900">${title}</p>
                            ${!isRead ? '<span class="mt-1.5 h-2 w-2 flex-shrink-0 rounded-full bg-indigo-600"></span>' : ''}
                        </div>
                        ${orderRef ? `<p class="mt-0.5 text-xs font-medium text-indigo-600">${escapeHtml(orderRef)}</p>` : ''}
                        <p class="mt-0.5 break-words text-xs leading-snug text-gray-700">${escapeHtml(description)}</p>
                        <div class="mt-1 flex items-center justify-between gap-2">
                            <span class="text-[11px] text-gray-500">${escapeHtml(timeAgo(notification.created_at))}</span>
                            ${safeId ? '<span class="text-[11px] font-medium text-indigo-600">View order &rarr;</span>' : ''}
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    function showMessage(text, className) {
        const container = list();
        if (container) {
            container.innerHTML = `<div class="px-4 py-4 text-center text-xs ${className}">${text}</div>`;
        }
    }

    function load() {
        if (loadPromise) return loadPromise;
        if (!list() || typeof api === 'undefined') return Promise.resolve();

        showMessage('Loading notifications…', 'text-gray-500');

        loadPromise = (async () => {
            try {
                const [response, countData] = await Promise.all([
                    api.get('/notifications'),
                    api.get('/notifications/unread-count'),
                ]);
                const notifications = Array.isArray(response) ? response : (response && response.data) || [];
                const unread = Number(countData && countData.unread_count) || 0;

                setBadge(unread);

                if (notifications.length === 0) {
                    showMessage('No notifications', 'text-gray-500');
                } else {
                    list().innerHTML = notifications.map(render).join('');
                }

                setMarkButton(unread);
            } catch (error) {
                console.error('Failed to load notifications:', error);
                // Keep the badge and any existing records: an API failure is not an empty list.
                showMessage('Unable to load notifications. Please try again.', 'text-red-600');
            } finally {
                loadPromise = null;
            }
        })();

        return loadPromise;
    }

    async function markAll() {
        if (markingInProgress) return;
        if (lastUnreadCount === 0) {
            feedback('No unread notifications', false);
            return;
        }

        const button = markButton();
        markingInProgress = true;
        if (button) {
            button.disabled = true;
            button.textContent = 'Marking…';
        }

        try {
            await api.markNotificationsRead();
            await load();
            feedback('All notifications marked as read', false);
        } catch (error) {
            console.error('Failed to mark notifications as read:', error);
            feedback('Could not mark as read. Please try again.', true);
            if (button) button.disabled = false;
        } finally {
            markingInProgress = false;
        }
    }

    function toggle() {
        const el = dropdown();
        if (!el) return;

        const willOpen = el.classList.contains('hidden');
        el.classList.toggle('hidden', !willOpen);

        if (willOpen) {
            if (typeof closeDropdown === 'function') closeDropdown();
            if (typeof closeMobileMenu === 'function') closeMobileMenu();
            load();
        }
    }

    function close() {
        const el = dropdown();
        if (el) el.classList.add('hidden');
    }

    async function openOrder(event) {
        const target = event.target && event.target.closest && event.target.closest('[data-order-id]');
        if (!target) return;

        const orderId = target.getAttribute('data-order-id');
        if (!/^\d+$/.test(orderId || '')) return;

        const notificationId = target.getAttribute('data-notification-id');
        const alreadyRead = target.dataset.isRead === 'true';

        const user = api.getUser();
        const page = user && user.role === 'seller' ? 'seller-order-detail.html' : 'order-detail.html';
        close();

        // Persist the read state in the database before navigating.
        if (notificationId && /^\d+$/.test(notificationId || '') && !alreadyRead && !markingIds.has(notificationId)) {
            const previous = lastUnreadCount ?? 0;
            if (previous > 0) setBadge(previous - 1); // immediate badge update
            markingIds.add(notificationId);
            try {
                await api.markNotificationRead(notificationId);
                await refreshUnreadCount(); // reconcile badge with the server count
                markRowRead(target);
            } catch (error) {
                console.error('Failed to mark notification as read:', error);
                await refreshUnreadCount().catch(() => {}); // restore the correct unread state
                feedback('Could not mark as read. You are still being taken to the order.', true);
            } finally {
                markingIds.delete(notificationId);
            }
        }

        window.location.href = page + '?id=' + encodeURIComponent(orderId);
    }

    function init() {
        const container = list();
        if (container && !container.dataset.notificationsBound) {
            container.dataset.notificationsBound = '1';
            container.addEventListener('click', openOrder);
            container.addEventListener('keydown', (event) => {
                if (event.key === 'Enter') openOrder(event);
            });
        }

        const el = dropdown();
        if (el && !el.dataset.notificationsOutsideBound) {
            el.dataset.notificationsOutsideBound = '1';
            document.addEventListener('click', (event) => {
                const bell = document.getElementById('notification-btn');
                if (el.classList.contains('hidden') || el.contains(event.target)) return;
                if (bell && bell.contains(event.target)) return;
                close();
            });
        }

        // Badge on page load. Bell-open refreshes reuse the same in-flight promise.
        if (api.getToken && api.getToken()) {
            load();
            startPolling();
        }

        // Refresh immediately when the tab/window becomes visible again;
        // polling is paused while hidden.
        document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    window.Notifications = { load, toggle, close, markAll };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
