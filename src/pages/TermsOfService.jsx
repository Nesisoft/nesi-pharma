import React from 'react';
import { Card, Button } from '@/components/common';
import { FileText, ArrowLeft } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

export const TermsOfService = () => {
  const navigate = useNavigate();

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-900 p-6">
      <div className="max-w-4xl mx-auto">
        <Button
          variant="ghost"
          icon={ArrowLeft}
          onClick={() => navigate(-1)}
          className="mb-6"
        >
          Back
        </Button>

        <Card className="p-8">
          <div className="flex items-center gap-3 mb-6">
            <div className="p-3 bg-blue-100 dark:bg-blue-900 rounded-lg">
              <FileText className="w-8 h-8 text-blue-600 dark:text-blue-400" />
            </div>
            <div>
              <h1 className="text-3xl font-bold text-slate-900 dark:text-white">
                Terms of Service
              </h1>
              <p className="text-slate-600 dark:text-slate-400 mt-1">
                Last updated: {new Date().toLocaleDateString()}
              </p>
            </div>
          </div>

          <div className="prose dark:prose-invert max-w-none space-y-6">
            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                1. Acceptance of Terms
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                By accessing and using Adurofie PMS (the "Service"), you accept and agree to be bound by the terms and provision of this agreement. If you do not agree to these terms, please do not use the Service.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                2. Description of Service
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                Adurofie PMS is a comprehensive pharmacy management system designed to help pharmacies manage their inventory, sales, customers, suppliers, and business operations. The Service includes features such as:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li>Point of Sale (POS) system</li>
                <li>Inventory management</li>
                <li>Customer relationship management</li>
                <li>Supplier management</li>
                <li>Sales and financial reporting</li>
                <li>Multi-branch support</li>
                <li>User access control</li>
              </ul>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                3. License and Access
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                Subject to your compliance with these Terms, we grant you a limited, non-exclusive, non-transferable, revocable license to access and use the Service for your internal business operations. The Service is provided on a subscription basis, and features available to you depend on your selected tier (Basic, Standard, Professional, or Enterprise).
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                4. User Accounts and Security
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                You are responsible for:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li>Maintaining the confidentiality of your account credentials</li>
                <li>All activities that occur under your account</li>
                <li>Notifying us immediately of any unauthorized access</li>
                <li>Ensuring your users comply with these Terms</li>
                <li>Implementing appropriate security measures for your data</li>
              </ul>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                5. Data and Privacy
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                Your use of the Service is also governed by our Privacy Policy. We store your data locally on your device using IndexedDB. We do not transmit your pharmacy data to external servers unless you explicitly enable cloud backup features (available in higher tiers).
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                6. Acceptable Use
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                You agree NOT to:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li>Use the Service for any illegal purposes</li>
                <li>Attempt to reverse engineer or decompile the Service</li>
                <li>Interfere with or disrupt the Service</li>
                <li>Share your license with unauthorized parties</li>
                <li>Use the Service to store or transmit malicious code</li>
                <li>Violate any applicable local, national, or international law</li>
              </ul>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                7. Subscription and Payment
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                The Service is offered in multiple tiers with different features and pricing. You are responsible for:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li>Paying all fees associated with your selected tier</li>
                <li>Providing accurate billing information</li>
                <li>Maintaining valid payment methods</li>
                <li>Understanding that subscription fees are non-refundable except as required by law</li>
              </ul>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                8. Intellectual Property
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                The Service, including all software, content, features, and functionality, is owned by Adurofie PMS and is protected by copyright, trademark, and other intellectual property laws. You retain ownership of your data, but grant us a license to process it as necessary to provide the Service.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                9. Disclaimers and Limitations
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                THE SERVICE IS PROVIDED "AS IS" AND "AS AVAILABLE" WITHOUT WARRANTIES OF ANY KIND. We do not guarantee that the Service will be uninterrupted, secure, or error-free. We are not liable for any data loss, though we encourage regular backups.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                10. Limitation of Liability
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                To the maximum extent permitted by law, Adurofie PMS shall not be liable for any indirect, incidental, special, consequential, or punitive damages, or any loss of profits or revenues, whether incurred directly or indirectly.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                11. Termination
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                We may terminate or suspend your access to the Service at any time, without prior notice or liability, for any reason, including breach of these Terms. Upon termination, your right to use the Service will immediately cease. You may cancel your subscription at any time through your account settings.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                12. Changes to Terms
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                We reserve the right to modify these Terms at any time. We will notify you of any changes by updating the "Last updated" date. Your continued use of the Service after changes constitutes acceptance of the new Terms.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                13. Governing Law
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                These Terms shall be governed by and construed in accordance with the laws of Ghana, without regard to its conflict of law provisions.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                14. Contact Information
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                If you have any questions about these Terms, please contact us at:
              </p>
              <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4 mt-3">
                <p className="text-slate-700 dark:text-slate-300">
                  <strong>Email:</strong> support@adurofiepms.com<br />
                  <strong>Address:</strong> Accra, Ghana
                </p>
              </div>
            </section>
          </div>

          <div className="mt-8 pt-6 border-t border-slate-200 dark:border-slate-700">
            <Button variant="primary" onClick={() => navigate(-1)}>
              I Understand
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
};
