document.addEventListener('DOMContentLoaded', async () => {

    console.log('Login JS loaded');

    // =========================
    // CHECK EXISTING LOGIN
    // =========================

    const existingToken = localStorage.getItem('token');
    const existingUser = localStorage.getItem('user');

    if (existingToken && existingUser) {

        try {

            const user = JSON.parse(existingUser);

            console.log('Existing session found:', user);

            // Notify the native Android bridge of the restored session so FCM
            // pushes target the correct account without a manual refresh.
            const existingToken = localStorage.getItem('token');
            await api.notifyAuthToken(existingToken, user.role);

            if (
                user.role === 'system_admin' ||
                user.role === 'admin'
            ) {

                window.location.href = './admin-dashboard.html';
                return;

            } else if (user.role === 'seller') {

                window.location.href = './seller-dashboard.html';
                return;

            } else {

                window.location.href = './index.html';
                return;

            }

        } catch (error) {

            console.error('Invalid stored user data');

            localStorage.removeItem('token');
            localStorage.removeItem('user');

        }

    }

    // =========================
    // FORM
    // =========================

    const form = document.getElementById('login-form');

    if (!form) {

        console.error('Login form not found');
        return;

    }

    // =========================
    // SESSION NOTICE (set by api.js when a stored session was rejected)
    // =========================

    const sessionNotice = sessionStorage.getItem('login_notice');

    if (sessionNotice) {

        sessionStorage.removeItem('login_notice');

        const noticeEl = document.getElementById('email-error');

        if (noticeEl) {

            noticeEl.textContent = sessionNotice;

            noticeEl.classList.remove('hidden');

        }

    }

    // =========================
    // PASSWORD TOGGLE
    // =========================

    const togglePasswordBtn =
        document.getElementById('toggle-password');

    const passwordInput =
        document.getElementById('password');

    const eyeIcon =
        document.getElementById('eye-icon');

    if (togglePasswordBtn) {

        togglePasswordBtn.addEventListener('click', () => {

            if (passwordInput.type === 'password') {

                passwordInput.type = 'text';

                eyeIcon.classList.remove('fa-eye');
                eyeIcon.classList.add('fa-eye-slash');

            } else {

                passwordInput.type = 'password';

                eyeIcon.classList.remove('fa-eye-slash');
                eyeIcon.classList.add('fa-eye');

            }

        });

    }

    // =========================
    // LOGIN SUBMIT
    // =========================

    form.addEventListener('submit', async (e) => {

        e.preventDefault();

        console.log('Login form submitted');

        const email =
            document.getElementById('email').value.trim();

        const password =
            document.getElementById('password').value.trim();

        if (!email || !password) {

            alert('Please fill all fields');
            return;

        }

        const submitButton =
            document.getElementById('submit-btn');

        try {

            submitButton.disabled = true;
            submitButton.innerHTML = 'Logging in...';

            const data = await api.post('/login', { email, password });

            // SAVE TOKEN
            api.setToken(data.token, data.user.role);

            // SAVE USER
            api.setUser(data.user);

            // =========================
            // ROLE REDIRECT
            // =========================

            if (
                data.user.role === 'system_admin' ||
                data.user.role === 'admin'
            ) {

                window.location.href =
                    './admin-dashboard.html';

            }
            else if (data.user.role === 'seller') {

                window.location.href =
                    './seller-dashboard.html';

            }
            else {

                await api.mergeLocalCartToServer();
                
                // Check for intended post-login destination (set by checkout.html)
                const intendedDest = sessionStorage.getItem('intendedDest');
                
                // Clear the temporary marker before navigating
                sessionStorage.removeItem('intendedDest');
                
                if (intendedDest === 'checkout') {

                    window.location.href = './checkout.html';

                } else {

                    window.location.href = './index.html';

                }

            }

        } catch (error) {

            console.error('LOGIN ERROR:', error);

            // api.js already handled 403 redirect for email verification
            if (error.message === 'Email not verified') {
                return;
            }

            const errorEl = document.getElementById('email-error');
            if (errorEl) {
                errorEl.textContent = error.data?.message || error.message || 'Server error';
                errorEl.classList.remove('hidden');
            } else {
                alert(error.data?.message || error.message || 'Server error');
            }

        } finally {

            submitButton.disabled = false;

            submitButton.innerHTML = 'Login';

        }

    });

});