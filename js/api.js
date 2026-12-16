// Auto-detect backend URL based on environment
const getApiBaseUrl = () => {
    const hostname = window.location.hostname;

    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') {
        return 'https://chattoshop-api.onrender.com/api';
    }

    return 'https://chattoshop-api.onrender.com/api';
};

const API_BASE_URL = 'https://chattoshop-api.onrender.com/api';

const formatCurrency = (amount) => {
    return '₱' + parseFloat(amount).toLocaleString('en-PH', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
};

const getStorageUrl = (path) => {
    if (!path) {
        return 'https://via.placeholder.com/300x300?text=No+Image';
    }

    // if full URL na
    if (path.startsWith('http')) {
        return encodeURI(path);
    }

    // remove domain if naa
    path = path.replace('https://chattoshop-api.onrender.com/', '');

    // convert backslashes to slashes
    path = path.replace(/\\/g, '/');

    // remove leading slash
    path = path.replace(/^\/+/, '');

    // remove duplicate storage
    if (path.startsWith('storage/')) {
        path = path.replace('storage/', '');
    }

    return encodeURI(`https://chattoshop-api.onrender.com/storage/${path}`);
};

const api = {
    baseUrl: API_BASE_URL,
    storageUrl: 'https://chattoshop-api.onrender.com',

    formatCurrency,
    getStorageUrl,
    
    getToken() {
        return localStorage.getItem('token');
    },
    
    setToken(token, role) {
        // Never log token values — only that a session was stored.
        this._logoutPromise = null;
        localStorage.setItem('token', token);
        // Notify the native Android bridge of the active auth token and role
        // so FCM pushes can be targeted to this account. Fire-and-forget: a
        // bridge failure must never break the login flow.
        this.notifyAuthToken(token, role);
    },
    
    removeToken() {
        localStorage.removeItem('token');
    },
    
    getUser() {
        const user = localStorage.getItem('user');
        return user ? JSON.parse(user) : null;
    },
    
    setUser(user) {
        localStorage.setItem('user', JSON.stringify(user));
        this.updateUserUI(user);
    },
    
    removeUser() {
        localStorage.removeItem('user');
    },

    // ---- Android WebView auth bridge -------------------------------------
    // The native Android WebView exposes window.ChattoShopAndroid with
    // setAuthToken(token, role) and onLogout(callbackId). The native side
    // acknowledges logout completion by calling window.__csLogoutResult(callbackId, success).
    // These methods are no-ops when the bridge is absent (normal browser
    // behavior is preserved).

    isAndroidBridge() {
        return !!window.ChattoShopAndroid
            && typeof window.ChattoShopAndroid.setAuthToken === 'function'
            && typeof window.ChattoShopAndroid.onLogout === 'function';
    },

    // Notify the native bridge of the active bearer token and the user role.
    // Never logs or exposes the token value. Fire-and-forget so login never
    // depends on it.
    async notifyAuthToken(token, role) {
        if (!token || !this.isAndroidBridge()) return;
        try {
            await window.ChattoShopAndroid.setAuthToken(token, role);
        } catch {
            // Bridge failure must not break the auth flow.
        }
    },

    // Share the pending acknowledgement across concurrent logout callers.
    _logoutPromise: null,

    notifyLogout() {
        if (this._logoutPromise) return this._logoutPromise;
        if (!this.isAndroidBridge()) return Promise.resolve();
        const callbackId = 'cs-logout-' + Date.now() + '-' + Math.random().toString(36).slice(2);
        this._logoutPromise = new Promise((resolve) => {
            let timer;
            const finish = (success) => {
                clearTimeout(timer);
                if (window.__csLogoutResult === callback) delete window.__csLogoutResult;
                resolve(success);
            };
            const callback = (id, success) => {
                if (id === callbackId) finish(success === true);
            };
            window.__csLogoutResult = callback;
            timer = setTimeout(() => finish(false), 3000);
            try {
                window.ChattoShopAndroid.onLogout(callbackId);
            } catch {
                finish(false);
            }
        });
        return this._logoutPromise;
    },

    // Clear a stale/invalid session and send the user to login exactly once.
    // Used when the server rejects the stored token (401), so the UI never
    // keeps showing an apparently logged-in account with a dead token.
    async handleUnauthorized() {
        await this.notifyLogout();
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        if (!window.__chattoLoginRedirect) {
            window.__chattoLoginRedirect = true;
            sessionStorage.setItem('login_notice', 'Your session has expired. Please log in again.');
            window.location.href = './login.html';
        }
    },
    
    updateUserUI(user) {
        const userName = document.getElementById('user-name');
        const userAvatar = document.getElementById('user-avatar');
        
        if (userName) userName.textContent = user?.name || 'User';
        if (userAvatar && user?.avatar) {
            userAvatar.src = this.getStorageUrl(user.avatar);
        }
    },
    
    async request(endpoint, options = {}) {
        const url = `${this.baseUrl}${endpoint}`;
        const token = this.getToken();
        
        console.log('Request:', endpoint, 'Authenticated:', !!token);
        
        const headers = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            ...options.headers,
        };
        
        if (token) {
            headers['Authorization'] = `Bearer ${token}`;
        } else {
            console.log('No token available for request');
        }
        
        const config = {
            ...options,
            headers,
        };
        
        try {
            const response = await fetch(url, config);
            
            if (response.status === 204) {
                return { success: true };
            }
            
            const text = await response.text();
            let data;
            try {
                data = JSON.parse(text);
            } catch {
                console.error('Failed to parse response:', text);
                throw new Error('Something went wrong while processing your request. Please try again later.');
            }
            
            // Log status only — response bodies can contain tokens (e.g. /login).
            console.log('Response:', response.status);
            
            if (!response.ok) {
                // 401 on an authenticated request means the stored token is
                // invalid or revoked. Clear the session and go to login
                // instead of leaving the UI in an apparently logged-in state.
                // Skipped for /login, where 401 simply means bad credentials.
                if (
                    response.status === 401 &&
                    token &&
                    !endpoint.startsWith('/login')
                ) {
                    this.handleUnauthorized();
                    const error = new Error(data.message || 'Your session has expired. Please log in again.');
                    error.data = data;
                    error.status = response.status;
                    throw error;
                }
                if (!options.skipVerificationRedirect && response.status === 403 && (data.needs_verification || (data.message && data.message.includes('not verified')))) {
                    localStorage.removeItem('token');
                    localStorage.removeItem('user');
                    if (data.email) {
                        sessionStorage.setItem('verify_email', data.email);
                    }
                    sessionStorage.setItem('verify_message', 'Please verify your email first.');
                    window.location.href = './verify-email.html';
                    throw new Error('Email not verified');
                }
                const error = new Error(data.message || data.error || 'Something went wrong while processing your request. Please try again later.');
                error.data = data;
                error.status = response.status;
                throw error;
            }
            
            return data;
        } catch (error) {
            if (error.message) {
                throw error;
            }
            throw new Error('Network error. Please check your connection.');
        }
    },
    
    get(endpoint) {
        return this.request(endpoint, { method: 'GET' });
    },
    
    post(endpoint, data, options = {}) {
        // Do not log the request body — it may contain credentials
        // (e.g. passwords on /login and /change-password).
        console.log('API POST:', this.baseUrl + endpoint);
        return this.request(endpoint, {
            method: 'POST',
            body: JSON.stringify(data),
            ...options,
        });
    },
    
    put(endpoint, data) {
        return this.request(endpoint, {
            method: 'PUT',
            body: JSON.stringify(data),
        });
    },
    
    delete(endpoint) {
        return this.request(endpoint, { method: 'DELETE' });
    },
    
    async markNotificationsRead() {
        return this.request(
            '/notifications/read-all',
            { method: 'POST' }
        );
    },

    // Mark a single notification as read. Ownership is enforced by the API.
    async markNotificationRead(id) {
        return this.request(`/notifications/${id}/read`, { method: 'POST' });
    },

    // Register an FCM device token for the authenticated user only.
    async registerDeviceToken(token, deviceId, deviceType) {
        return this.request('/device-tokens/register', {
            method: 'POST',
            body: JSON.stringify({ fcm_token: token, device_id: deviceId, device_type: deviceType }),
        });
    },

    // Remove a specific FCM device token for the authenticated user.
    async removeDeviceToken(token) {
        return this.request('/device-tokens/remove', {
            method: 'DELETE',
            body: JSON.stringify({ fcm_token: token }),
        });
    },

    // Remove all FCM device tokens for the authenticated user (logout / account switch).
    async removeAllDeviceTokens() {
        return this.request('/device-tokens', { method: 'DELETE' });
    },
    
    async upload(endpoint, formData, method = 'POST') {
        const url = `${this.baseUrl}${endpoint}`;
        const token = this.getToken();
        
        if (method !== 'POST') {
            formData.append('_method', method);
        }
        
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Accept': 'application/json',
            },
            body: formData,
        });
        
        if (response.status === 204) {
            return { success: true };
        }
        
        const text = await response.text();
        let data;
        try {
            data = JSON.parse(text);
        } catch {
            throw new Error(`Server error: ${response.status}`);
        }
        
        if (!response.ok) {
            // Same session handling as request(): a 401 here means the
            // stored token is invalid or revoked — clear it and go to login.
            if (response.status === 401 && token) {
                this.handleUnauthorized();
                const error = new Error(data.message || 'Your session has expired. Please log in again.');
                error.data = data;
                error.status = response.status;
                throw error;
            }
            if (response.status === 403 && (data.needs_verification || (data.message && data.message.includes('not verified')))) {
                localStorage.removeItem('token');
                localStorage.removeItem('user');
                if (data.email) {
                    sessionStorage.setItem('verify_email', data.email);
                }
                sessionStorage.setItem('verify_message', 'Please verify your email first.');
                window.location.href = './verify-email.html';
                throw new Error('Email not verified');
            }
            const error = new Error(data.message || data.error || 'Upload failed');
            error.data = data;
            error.status = response.status;
            throw error;
        }
        
        return data;
    },

    /*
    |--------------------------------------------------------------------------
    | CART
    | Server cart for logged-in customers, localStorage for guests.
    |--------------------------------------------------------------------------
    */

    isLoggedIn() {
        return !!this.getToken() && !!this.getUser();
    },

    getLocalCart() {
        try {
            return JSON.parse(localStorage.getItem('cart')) || [];
        } catch (e) {
            return [];
        }
    },

    setLocalCart(items) {
        localStorage.setItem('cart', JSON.stringify(items));
    },

    clearLocalCart() {
        localStorage.removeItem('cart');
    },

    async mergeLocalCartToServer() {
        if (!this.isLoggedIn()) return;
        const local = this.getLocalCart();
        if (!local.length) return;
        for (const item of local) {
            try {
                await this.post('/cart/items', {
                    product_id: item.id,
                    quantity: Math.min(item.quantity, item.stock || item.quantity)
                });
            } catch (e) {
                // skip items that are no longer available
            }
        }
        this.clearLocalCart();
    },

    async cartGetItems() {
        const user = this.getUser();
        if (this.isLoggedIn() && user && user.role === 'customer') {
            await this.mergeLocalCartToServer();
            const data = await this.get('/cart');
            return (data.items || []).map(item => ({
                id: item.product_id,
                name: item.product?.name || 'Product',
                price: parseFloat(item.product?.price || 0),
                image: item.product?.image || '',
                stock: item.product?.stock || 0,
                quantity: item.quantity
            }));
        }
        if (this.isLoggedIn()) {
            return [];
        }
        return this.getLocalCart();
    },

    async cartCount() {
        const items = await this.cartGetItems();
        return items.reduce((sum, item) => sum + item.quantity, 0);
    },

    async cartAdd(product, qty) {
        qty = parseInt(qty, 10) || 1;
        if (qty < 1) throw new Error('Quantity must be at least 1.');
        if (this.isLoggedIn()) {
            return await this.post('/cart/items', {
                product_id: product.id,
                quantity: qty
            });
        }
        const items = this.getLocalCart();
        const existing = items.find(item => item.id === product.id);
        const totalQty = (existing ? existing.quantity : 0) + qty;
        if (totalQty > product.stock) throw new Error('Maximum available stock reached.');
        if (existing) {
            existing.quantity = totalQty;
        } else {
            items.push({
                id: product.id,
                name: product.name,
                price: parseFloat(product.price),
                image: product.image || '',
                stock: product.stock,
                quantity: qty
            });
        }
        this.setLocalCart(items);
    },

    async cartSetQuantity(productId, qty) {
        qty = parseInt(qty, 10);
        if (qty < 1) throw new Error('Quantity must be at least 1.');
        if (this.isLoggedIn()) {
            return await this.put('/cart/items/' + productId, { quantity: qty });
        }
        const items = this.getLocalCart();
        const existing = items.find(item => item.id === productId);
        if (!existing) throw new Error('Item not found in cart.');
        if (qty > existing.stock) throw new Error('Maximum available stock reached.');
        existing.quantity = qty;
        this.setLocalCart(items);
    },

    async cartRemoveItem(productId) {
        if (this.isLoggedIn()) {
            return await this.delete('/cart/items/' + productId);
        }
        this.setLocalCart(this.getLocalCart().filter(item => item.id !== productId));
    },

    async cartClear() {
        if (this.isLoggedIn()) {
            try {
                await this.delete('/cart');
            } catch (e) {
                // ignore clear failures
            }
        }
        this.clearLocalCart();
    },

    async updateCartBadge() {
        const el = document.getElementById('cart-count');
        if (!el) return;
        try {
            const count = await this.cartCount();
            el.textContent = count;
            if (count > 0) {
                el.classList.remove('hidden');
                el.classList.remove('badge-pulse');
                void el.offsetWidth;
                el.classList.add('badge-pulse');
            } else {
                el.classList.add('hidden');
            }
        } catch (error) {
            console.error('Failed to load cart count:', error);
        }
    }
};

window.api = api;