document.querySelectorAll('[data-product-row-form]').forEach((form) => {
  form.addEventListener('submit', () => {
    const row = form.closest('tr');
    if (!row) return;

    const setHiddenValue = (field, value) => {
      const hidden = form.querySelector(`input[name="${field}"]`);
      if (hidden) hidden.value = value;
    };

    const readBulkValue = (field) => {
      const input = row.querySelector(`[name$="[${field}]"]`);
      return input ? input.value : form.querySelector(`input[name="${field}"]`)?.value || '';
    };

    setHiddenValue('name', readBulkValue('name'));
    setHiddenValue('sku', readBulkValue('sku'));
    setHiddenValue('price', readBulkValue('price'));
    setHiddenValue('cost', readBulkValue('cost'));
    setHiddenValue('stock', readBulkValue('stock'));
    setHiddenValue('min_stock', readBulkValue('min_stock'));
  });
});
