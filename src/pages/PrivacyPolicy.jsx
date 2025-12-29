import React from 'react';
import { Card, Button } from '@/components/common';
import { Shield, ArrowLeft } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

export const PrivacyPolicy = () => {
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
            <div className="p-3 bg-green-100 dark:bg-green-900 rounded-lg">
              <Shield className="w-8 h-8 text-green-600 dark:text-green-400" />
            </div>
            <div>
              <h1 className="text-3xl font-bold text-slate-900 dark:text-white">
                Privacy Policy
              </h1>
              <p className="text-slate-600 dark:text-slate-400 mt-1">
                Last updated: {new Date().toLocaleDateString()}
              </p>
            </div>
          </div>

          <div className="prose dark:prose-invert max-w-none space-y-6">
            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                1. Introduction
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                PharmaPMS ("we", "our", or "us") is committed to protecting your privacy. This Privacy Policy explains how we collect, use, disclose, and safeguard your information when you use our pharmacy management system (the "Service").
              </p>
              <p className="text-slate-600 dark:text-slate-300 mt-2">
                Please read this privacy policy carefully. If you do not agree with the terms of this privacy policy, please do not use the Service.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                2. Information We Collect
              </h2>

              <h3 className="text-xl font-semibold text-slate-900 dark:text-white mt-4 mb-2">
                2.1 Information You Provide
              </h3>
              <p className="text-slate-600 dark:text-slate-300">
                We collect information that you voluntarily provide when using the Service:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li><strong>Account Information:</strong> Username, email address, full name, phone number, role</li>
                <li><strong>Organization Data:</strong> Pharmacy name, address, license information</li>
                <li><strong>Business Data:</strong> Products, inventory, sales transactions, customer information, supplier details</li>
                <li><strong>Financial Data:</strong> Pricing, costs, payment records (stored locally)</li>
              </ul>

              <h3 className="text-xl font-semibold text-slate-900 dark:text-white mt-4 mb-2">
                2.2 Automatically Collected Information
              </h3>
              <p className="text-slate-600 dark:text-slate-300">
                When you use the Service, we may automatically collect:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li><strong>Usage Data:</strong> Features used, pages visited, time spent in the application</li>
                <li><strong>Device Information:</strong> Browser type, operating system, device identifiers</li>
                <li><strong>Error Logs:</strong> Application errors and performance data (via Sentry, if enabled)</li>
              </ul>

              <h3 className="text-xl font-semibold text-slate-900 dark:text-white mt-4 mb-2">
                2.3 Customer Data
              </h3>
              <p className="text-slate-600 dark:text-slate-300">
                If you use our customer management features, you may store:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li>Customer names and contact information</li>
                <li>Purchase history</li>
                <li>Medical information (allergies, conditions) - stored locally only</li>
                <li>Loyalty program data</li>
              </ul>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                3. How We Use Your Information
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                We use the collected information for:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li><strong>Service Provision:</strong> To operate and maintain the pharmacy management system</li>
                <li><strong>User Authentication:</strong> To verify your identity and manage access</li>
                <li><strong>Feature Access:</strong> To enforce tier-based feature restrictions</li>
                <li><strong>Customer Support:</strong> To respond to your requests and provide technical support</li>
                <li><strong>Service Improvement:</strong> To analyze usage patterns and improve our Service</li>
                <li><strong>Error Monitoring:</strong> To detect, prevent, and address technical issues</li>
                <li><strong>Legal Compliance:</strong> To comply with applicable laws and regulations</li>
              </ul>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                4. Data Storage and Security
              </h2>

              <h3 className="text-xl font-semibold text-slate-900 dark:text-white mt-4 mb-2">
                4.1 Local Storage
              </h3>
              <p className="text-slate-600 dark:text-slate-300">
                PharmaPMS primarily stores your data locally on your device using IndexedDB. This means:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li>Your pharmacy data remains on your device</li>
                <li>We do not have access to your business data unless you use cloud backup (Professional/Enterprise tiers)</li>
                <li>You are responsible for backing up your data</li>
                <li>Clearing browser data will delete your pharmacy data</li>
              </ul>

              <h3 className="text-xl font-semibold text-slate-900 dark:text-white mt-4 mb-2">
                4.2 Security Measures
              </h3>
              <p className="text-slate-600 dark:text-slate-300">
                We implement security measures including:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li>Password hashing using bcrypt</li>
                <li>Input validation and sanitization</li>
                <li>Role-based access control</li>
                <li>HTTPS encryption for data in transit</li>
                <li>Regular security updates</li>
              </ul>

              <h3 className="text-xl font-semibold text-slate-900 dark:text-white mt-4 mb-2">
                4.3 Third-Party Services
              </h3>
              <p className="text-slate-600 dark:text-slate-300">
                We may use third-party services for:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li><strong>Sentry:</strong> Error tracking and performance monitoring (if enabled)</li>
                <li><strong>Cloud Backup:</strong> Optional cloud storage for data backup (Professional/Enterprise tiers)</li>
              </ul>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                5. Data Sharing and Disclosure
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                We do NOT sell, trade, or rent your personal information to third parties. We may share your information only in the following circumstances:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li><strong>With Your Consent:</strong> When you explicitly authorize us to share information</li>
                <li><strong>Service Providers:</strong> With trusted third-party service providers who assist in operating our Service (e.g., cloud storage, error tracking)</li>
                <li><strong>Legal Requirements:</strong> When required by law or to protect our rights</li>
                <li><strong>Business Transfers:</strong> In connection with a merger, acquisition, or sale of assets</li>
              </ul>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                6. Your Rights and Choices
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                You have the following rights regarding your data:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li><strong>Access:</strong> Request access to your personal data</li>
                <li><strong>Correction:</strong> Request correction of inaccurate data</li>
                <li><strong>Deletion:</strong> Request deletion of your data</li>
                <li><strong>Export:</strong> Export your data in common formats (CSV, Excel)</li>
                <li><strong>Opt-Out:</strong> Disable error tracking and analytics</li>
                <li><strong>Data Portability:</strong> Transfer your data to another service</li>
              </ul>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                7. Customer Data Privacy
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                If you store customer information in PharmaPMS, you are the data controller and are responsible for:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li>Obtaining proper consent from your customers</li>
                <li>Complying with applicable data protection laws (e.g., Ghana Data Protection Act)</li>
                <li>Implementing appropriate security measures</li>
                <li>Honoring customer data rights requests</li>
                <li>Securely disposing of customer data when no longer needed</li>
              </ul>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                8. Children's Privacy
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                Our Service is not intended for use by children under the age of 18. We do not knowingly collect personal information from children under 18. If you are a parent or guardian and believe your child has provided us with personal information, please contact us.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                9. Data Retention
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                We retain your data as long as your account is active or as needed to provide the Service. You can delete your data at any time through the application settings. For data stored locally, clearing your browser data will remove all pharmacy information.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                10. International Data Transfers
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                Your data is primarily stored locally on your device. If you use cloud backup features, your data may be transferred to and stored in servers located in different countries. We ensure appropriate safeguards are in place to protect your information.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                11. Changes to This Privacy Policy
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                We may update this Privacy Policy from time to time. We will notify you of any changes by updating the "Last updated" date and, for material changes, we will provide a more prominent notice. Your continued use of the Service after any modifications indicates your acceptance of the updated Privacy Policy.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                12. Contact Us
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                If you have questions about this Privacy Policy or wish to exercise your data rights, please contact us:
              </p>
              <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-4 mt-3">
                <p className="text-slate-700 dark:text-slate-300">
                  <strong>Email:</strong> privacy@pharmapms.com<br />
                  <strong>Support Email:</strong> support@pharmapms.com<br />
                  <strong>Address:</strong> Accra, Ghana
                </p>
              </div>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-slate-900 dark:text-white mb-3">
                13. Compliance
              </h2>
              <p className="text-slate-600 dark:text-slate-300">
                We are committed to complying with applicable data protection laws, including:
              </p>
              <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 ml-4 mt-2 space-y-1">
                <li>Ghana Data Protection Act, 2012 (Act 843)</li>
                <li>General Data Protection Regulation (GDPR) where applicable</li>
                <li>Other applicable local and international privacy regulations</li>
              </ul>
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
