-- Make the admin account an admin. Everyone else stays 'user'.
-- New admins can be made later from the app (Admin > Users) by an existing admin.
UPDATE users SET role = 'admin' WHERE username = 'admin@test.com';
