import React, { useState } from 'react';
import { Input, Select, Button } from '@/components/common';
import { Plus, Trash2 } from 'lucide-react';

export const PrescriptionForm = ({ onSubmit, onCancel }) => {
  const [formData, setFormData] = useState({
    prescription_number: '',
    customer_name: '',
    customer_phone: '',
    prescriber_name: '',
    prescriber_license: '',
    prescription_date: new Date().toISOString().split('T')[0],
    items: [{ product_id: '', dosage: '', duration: '', quantity: '' }],
    notes: '',
  });
  
  const handleChange = (e) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };
  
  const handleItemChange = (index, field, value) => {
    const newItems = [...formData.items];
    newItems[index][field] = value;
    setFormData({ ...formData, items: newItems });
  };
  
  const addItem = () => {
    setFormData({
      ...formData,
      items: [...formData.items, { product_id: '', dosage: '', duration: '', quantity: '' }],
    });
  };
  
  const removeItem = (index) => {
    const newItems = formData.items.filter((_, i) => i !== index);
    setFormData({ ...formData, items: newItems });
  };
  
  const handleSubmit = (e) => {
    e.preventDefault();
    onSubmit(formData);
  };
  
  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="grid grid-cols-2 gap-4">
        <Input
          label="Prescription Number"
          name="prescription_number"
          value={formData.prescription_number}
          onChange={handleChange}
          required
        />
        <Input
          label="Prescription Date"
          name="prescription_date"
          type="date"
          value={formData.prescription_date}
          onChange={handleChange}
          required
        />
      </div>
      
      <div className="grid grid-cols-2 gap-4">
        <Input
          label="Patient Name"
          name="customer_name"
          value={formData.customer_name}
          onChange={handleChange}
          required
        />
        <Input
          label="Patient Phone"
          name="customer_phone"
          value={formData.customer_phone}
          onChange={handleChange}
          required
        />
      </div>
      
      <div className="grid grid-cols-2 gap-4">
        <Input
          label="Prescriber Name"
          name="prescriber_name"
          value={formData.prescriber_name}
          onChange={handleChange}
          required
        />
        <Input
          label="Prescriber License"
          name="prescriber_license"
          value={formData.prescriber_license}
          onChange={handleChange}
        />
      </div>
      
      <div>
        <div className="flex justify-between items-center mb-3">
          <label className="block text-sm font-medium text-slate-700">
            Prescribed Medicines
          </label>
          <Button type="button" size="sm" variant="outline" icon={Plus} onClick={addItem}>
            Add Medicine
          </Button>
        </div>
        
        <div className="space-y-3">
          {formData.items.map((item, index) => (
            <div key={index} className="flex gap-3 items-start p-4 border border-slate-200 rounded-lg">
              <div className="flex-1 grid grid-cols-4 gap-3">
                <Input
                  placeholder="Medicine name"
                  value={item.product_id}
                  onChange={(e) => handleItemChange(index, 'product_id', e.target.value)}
                  required
                />
                <Input
                  placeholder="Dosage"
                  value={item.dosage}
                  onChange={(e) => handleItemChange(index, 'dosage', e.target.value)}
                  required
                />
                <Input
                  placeholder="Duration (days)"
                  type="number"
                  value={item.duration}
                  onChange={(e) => handleItemChange(index, 'duration', e.target.value)}
                  required
                />
                <Input
                  placeholder="Quantity"
                  type="number"
                  value={item.quantity}
                  onChange={(e) => handleItemChange(index, 'quantity', e.target.value)}
                  required
                />
              </div>
              {formData.items.length > 1 && (
                <button
                  type="button"
                  onClick={() => removeItem(index)}
                  className="p-2 text-red-600 hover:bg-red-50 rounded"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
      
      <div>
        <label className="block text-sm font-medium text-slate-700 mb-1.5">Notes</label>
        <textarea
          name="notes"
          value={formData.notes}
          onChange={handleChange}
          rows="3"
          className="w-full px-4 py-2.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          placeholder="Additional notes..."
        />
      </div>
      
      <div className="flex justify-end space-x-3">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary">
          Save Prescription
        </Button>
      </div>
    </form>
  );
};
