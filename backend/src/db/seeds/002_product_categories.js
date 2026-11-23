/**
 * Seed: Create default product categories
 *
 * Default pharmacy product categories for initial setup
 */
import { randomUUID as uuidv4 } from 'node:crypto';

export async function seed(knex) {
  const now = new Date().toISOString();
  const organizationId = '00000000-0000-0000-0000-000000000001'; // Default org from admin seed

  // Check if categories already exist
  const existingCategories = await knex('product_categories')
    .where('organization_id', organizationId)
    .first();

  if (existingCategories) {
    console.log('Product categories already exist, skipping seed');
    return;
  }

  // Default pharmacy product categories
  const categories = [
    { name: 'Prescription Medications', description: 'Medications requiring a valid prescription' },
    { name: 'Over-the-Counter (OTC)', description: 'Non-prescription medications' },
    { name: 'Pain Relief', description: 'Analgesics and pain management products' },
    { name: 'Antibiotics', description: 'Antibacterial medications' },
    { name: 'Vitamins & Supplements', description: 'Dietary supplements and vitamins' },
    { name: 'First Aid', description: 'First aid supplies and wound care' },
    { name: 'Cold & Flu', description: 'Cold, cough, and flu remedies' },
    { name: 'Allergy', description: 'Antihistamines and allergy relief' },
    { name: 'Digestive Health', description: 'Antacids, laxatives, and digestive aids' },
    { name: 'Skin Care', description: 'Dermatological products and skin treatments' },
    { name: 'Eye & Ear Care', description: 'Ophthalmic and otic products' },
    { name: 'Diabetes Care', description: 'Diabetes management supplies and medications' },
    { name: 'Heart & Blood Pressure', description: 'Cardiovascular medications' },
    { name: 'Respiratory', description: 'Asthma and respiratory medications' },
    { name: 'Baby & Child Care', description: 'Pediatric products and baby care items' },
    { name: 'Personal Care', description: 'Hygiene and personal care products' },
    { name: 'Medical Devices', description: 'Blood pressure monitors, thermometers, etc.' },
    { name: 'Herbal & Natural', description: 'Herbal remedies and natural products' },
  ];

  const categoryRecords = categories.map((cat) => ({
    id: uuidv4(),
    organization_id: organizationId,
    name: cat.name,
    description: cat.description,
    is_active: 1,
    created_at: now,
    updated_at: now,
  }));

  await knex('product_categories').insert(categoryRecords);

  console.log(`Created ${categories.length} product categories`);
}
