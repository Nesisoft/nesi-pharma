/**
 * Seed: Create default organization, branch, and admin user
 *
 * Default admin credentials:
 * - username: admin
 * - password: admin123
 */
import bcrypt from 'bcryptjs';
import { randomUUID as uuidv4 } from 'node:crypto';

export async function seed(knex) {
  const now = new Date().toISOString();

  // Fixed IDs for predictable seeding
  const organizationId = '00000000-0000-0000-0000-000000000001';
  const branchId = '00000000-0000-0000-0000-000000000001';
  const adminUserId = '00000000-0000-0000-0000-000000000001';

  // Check if admin user already exists
  const existingUser = await knex('users').where('username', 'admin').first();
  if (existingUser) {
    console.log('Admin user already exists, skipping seed');
    return;
  }

  // Check if organization exists
  const existingOrg = await knex('organizations').where('id', organizationId).first();
  if (!existingOrg) {
    // Create default organization
    await knex('organizations').insert({
      id: organizationId,
      name: 'Default Pharmacy',
      email: 'admin@pharmacy.local',
      phone: '+1234567890',
      address: '123 Main Street',
      subscription_tier: 'professional',
      is_active: 1,
      created_at: now,
      updated_at: now,
    });
    console.log('Created default organization');
  }

  // Check if branch exists
  const existingBranch = await knex('branches').where('id', branchId).first();
  if (!existingBranch) {
    // Create default branch
    await knex('branches').insert({
      id: branchId,
      organization_id: organizationId,
      name: 'Main Branch',
      address: '123 Main Street',
      phone: '+1234567890',
      email: 'main@pharmacy.local',
      is_active: 1,
      is_main: 1,
      created_at: now,
    });
    console.log('Created default branch');
  }

  // Hash the password
  const passwordHash = await bcrypt.hash('admin123', 10);

  // Create admin user
  await knex('users').insert({
    id: adminUserId,
    organization_id: organizationId,
    branch_id: branchId,
    username: 'admin',
    email: 'admin@pharmacy.local',
    password_hash: passwordHash,
    full_name: 'System Administrator',
    phone: '+1234567890',
    role: 'admin',
    is_active: 1,
    password_reset_required: false,
    created_at: now,
    updated_at: now,
  });

  console.log('Created admin user (username: admin, password: admin123)');
}
