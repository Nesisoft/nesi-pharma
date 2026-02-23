import React, { useState } from 'react';
import { Card, Button, Input } from '@/components/common';
import {
    HelpCircle,
    Mail,
    Phone,
    MessageSquare,
    Book,
    FileText,
    AlertCircle,
    CheckCircle,
    ExternalLink,
    Send,
    Info,
    Loader2
} from 'lucide-react';
import api from '@/api/client';
import toast from 'react-hot-toast';

export const Support = () => {
    const [feedbackForm, setFeedbackForm] = useState({
        subject: '',
        message: '',
        email: '',
    });
    const [submitting, setSubmitting] = useState(false);

    const handleSubmitFeedback = async (e) => {
        e.preventDefault();
        setSubmitting(true);

        try {
            await api.post('/feedback', feedbackForm);
            toast.success('Thank you for your feedback! We will get back to you soon.');
            setFeedbackForm({ subject: '', message: '', email: '' });
        } catch (error) {
            console.error('Error submitting feedback:', error);
            toast.error(error.message || 'Failed to submit feedback. Please try again.');
        } finally {
            setSubmitting(false);
        }
    };

    const faqs = [
        {
            question: 'How do I process a refund?',
            answer: 'Navigate to Sales History, find the transaction you want to refund, click the refund icon, select the items and reason for refund, then process the refund.'
        },
        {
            question: 'How do I add a new product?',
            answer: 'Go to Products page, click "Add Product", fill in the product details including name, barcode, pricing, and stock information, then click Save.'
        },
        {
            question: 'How do I manage low stock alerts?',
            answer: 'Set reorder levels when creating/editing products. The system will automatically alert you when stock falls below these levels on the Low Stock Alerts page.'
        },
        {
            question: 'Can I work offline?',
            answer: 'Yes! This system is designed to work offline. All data is stored locally on your device. Sync functionality is available in higher tiers for multi-device setups.'
        },
        {
            question: 'How do I open/close a cash session?',
            answer: 'Go to Cash Reconciliation page. Click "Start Session" to begin and enter your opening balance. Click "End Session" to close and reconcile your cash drawer.'
        },
        {
            question: 'How do I export reports?',
            answer: 'Most pages have an Export button that allows you to download data as Excel files. Look for the Export or Download icon in the filter section.'
        },
        {
            question: 'How do I manage user permissions?',
            answer: 'Go to Users page (Admin only). Each user role has different permissions: Admin (full access), Pharmacist (sales, inventory, reports), Technician (inventory only), Cashier (POS only).'
        },
        {
            question: 'What happens when products expire?',
            answer: 'The system tracks expiry dates for all batches. Check the Expiry Alerts page to see products expiring soon and take action before they expire.'
        }
    ];

    const quickLinks = [
        {
            title: 'Getting Started Guide',
            description: 'Learn the basics of using the Pharmacy Management System',
            icon: Book,
            link: '#'
        },
        {
            title: 'User Manual',
            description: 'Complete documentation for all features',
            icon: FileText,
            link: '#'
        },
        {
            title: 'Video Tutorials',
            description: 'Watch step-by-step video guides',
            icon: ExternalLink,
            link: '#'
        },
        {
            title: 'Troubleshooting',
            description: 'Common issues and how to fix them',
            icon: AlertCircle,
            link: '#'
        }
    ];

    return (
        <div>
            <div className="mb-6">
                <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Support & Help</h1>
                <p className="text-slate-600 dark:text-slate-300 mt-1">Get help and learn how to use the system</p>
            </div>

            {/* Contact Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                <Card className="bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800">
                    <div className="flex items-center gap-3">
                        <div className="p-3 bg-blue-100 dark:bg-blue-800/50 rounded-lg">
                            <Mail className="w-6 h-6 text-blue-600 dark:text-blue-400" />
                        </div>
                        <div>
                            <div className="text-blue-600 dark:text-blue-400 text-sm font-medium">Email Support</div>
                            <div className="text-sm font-semibold text-blue-900 dark:text-blue-100">
                                info@nesisoft.com
                            </div>
                            <div className="text-xs text-blue-600 dark:text-blue-400">Response within 24 hours</div>
                        </div>
                    </div>
                </Card>

                <Card className="bg-purple-50 dark:bg-purple-900/20 border-purple-200 dark:border-purple-800">
                    <div className="flex items-center gap-3">
                        <div className="p-3 bg-purple-100 dark:bg-purple-800/50 rounded-lg">
                            <Phone className="w-6 h-6 text-purple-600 dark:text-purple-400" />
                        </div>
                        <div>
                            <div className="text-purple-600 dark:text-purple-400 text-sm font-medium">Phone Support</div>
                            <div className="text-sm font-semibold text-purple-900 dark:text-purple-100">
                                +233 55 314 0807
                            </div>
                            <div className="text-xs text-purple-600 dark:text-purple-400">Mon-Fri, 9am-3pm GMT</div>
                        </div>
                    </div>
                </Card>

                <Card className="bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800">
                    <div className="flex items-center gap-3">
                        <div className="p-3 bg-green-100 dark:bg-green-800/50 rounded-lg">
                            <MessageSquare className="w-6 h-6 text-green-600 dark:text-green-400" />
                        </div>
                        <div>
                            <div className="text-green-600 dark:text-green-400 text-sm font-medium">WhatsApp</div>
                            <div className="text-sm font-semibold text-green-900 dark:text-green-100">
                                +233 55 314 0807
                            </div>
                            <div className="text-xs text-green-600 dark:text-green-400">Quick responses</div>
                        </div>
                    </div>
                </Card>
            </div>

            {/* Quick Help Links */}
            <div className="mb-6">
                <h2 className="text-lg font-semibold text-slate-900 dark:text-white mb-4">Quick Help</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                    {quickLinks.map((link, index) => (
                        <Card key={index} className="hover:shadow-md transition-shadow cursor-pointer">
                            <a href={link.link} className="block">
                                <div className="flex items-start gap-3">
                                    <div className="p-2 bg-slate-100 dark:bg-slate-700 rounded-lg">
                                        <link.icon className="w-5 h-5 text-slate-600 dark:text-slate-300" />
                                    </div>
                                    <div className="flex-1">
                                        <h3 className="font-medium text-slate-900 dark:text-white">{link.title}</h3>
                                        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">{link.description}</p>
                                    </div>
                                </div>
                            </a>
                        </Card>
                    ))}
                </div>
            </div>

            {/* System Information */}
            <Card className="mb-6">
                <h2 className="text-lg font-semibold text-slate-900 dark:text-white mb-4 flex items-center gap-2">
                    <Info className="w-5 h-5" />
                    System Information
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
                        <div className="text-sm text-slate-500 dark:text-slate-400">Version</div>
                        <div className="font-medium text-slate-900 dark:text-white">1.0.0</div>
                    </div>
                    <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
                        <div className="text-sm text-slate-500 dark:text-slate-400">Database</div>
                        <div className="font-medium text-slate-900 dark:text-white">Local</div>
                    </div>
                    <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
                        <div className="text-sm text-slate-500 dark:text-slate-400">System</div>
                        <div className="font-medium text-slate-900 dark:text-white">{navigator.userAgent.split(' ').pop()}</div>
                    </div>
                    <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
                        <div className="text-sm text-slate-500 dark:text-slate-400">Storage Used</div>
                        <div className="font-medium text-slate-900 dark:text-white">
                            {navigator.storage && navigator.storage.estimate ? 'Calculating...' : 'Not available'}
                        </div>
                    </div>
                </div>
            </Card>

            {/* FAQ Section */}
            <Card className="mb-6">
                <h2 className="text-lg font-semibold text-slate-900 dark:text-white mb-4 flex items-center gap-2">
                    <HelpCircle className="w-5 h-5" />
                    Frequently Asked Questions
                </h2>
                <div className="space-y-4">
                    {faqs.map((faq, index) => (
                        <div key={index} className="border-b border-slate-200 dark:border-slate-700 pb-4 last:border-0">
                            <h3 className="font-medium text-slate-900 dark:text-white mb-2 flex items-start gap-2">
                                <CheckCircle className="w-5 h-5 text-green-500 flex-shrink-0 mt-0.5" />
                                {faq.question}
                            </h3>
                            <p className="text-slate-600 dark:text-slate-400 text-sm ml-7">{faq.answer}</p>
                        </div>
                    ))}
                </div>
            </Card>

            {/* Feedback Form */}
            <Card>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-white mb-4 flex items-center gap-2">
                    <Send className="w-5 h-5" />
                    Send Feedback or Report Issue
                </h2>
                <form onSubmit={handleSubmitFeedback} className="space-y-4">
                    <Input
                        label="Your Email"
                        type="email"
                        placeholder="your.email@example.com"
                        value={feedbackForm.email}
                        onChange={(e) => setFeedbackForm({ ...feedbackForm, email: e.target.value })}
                        required
                    />
                    <Input
                        label="Subject"
                        placeholder="Brief description of your issue or feedback"
                        value={feedbackForm.subject}
                        onChange={(e) => setFeedbackForm({ ...feedbackForm, subject: e.target.value })}
                        required
                    />
                    <div>
                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                            Message
                        </label>
                        <textarea
                            className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                            rows="5"
                            placeholder="Please provide details about your issue or feedback..."
                            value={feedbackForm.message}
                            onChange={(e) => setFeedbackForm({ ...feedbackForm, message: e.target.value })}
                            required
                        />
                    </div>
                    <div className="flex justify-end">
                        <Button type="submit" variant="primary" disabled={submitting}>
                            {submitting ? (
                                <>
                                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                    Submitting...
                                </>
                            ) : (
                                'Submit Feedback'
                            )}
                        </Button>
                    </div>
                </form>
            </Card>
        </div>
    );
};
