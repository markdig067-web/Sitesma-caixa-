const form = document.querySelector('[data-sale-form]');

if (form) {
  const items = form.querySelector('[data-items]');
  const addButton = form.querySelector('[data-add-item]');
  const totalEl = form.querySelector('[data-total]');

  function formatMoney(value) {
    return Number(value || 0).toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL'
    });
  }

  function updateTotals() {
    let total = 0;
    form.querySelectorAll('[data-row]').forEach((row) => {
      const product = row.querySelector('[data-product]');
      const quantity = row.querySelector('[data-quantity]');
      const option = product.options[product.selectedIndex];
      const price = Number(option?.dataset.price || 0);
      const subtotal = price * Number(quantity.value || 0);
      row.querySelector('[data-subtotal]').textContent = formatMoney(subtotal);
      total += subtotal;
    });
    totalEl.textContent = formatMoney(total);
  }

  addButton.addEventListener('click', () => {
    const firstRow = items.querySelector('[data-row]');
    const clone = firstRow.cloneNode(true);
    clone.querySelector('[data-product]').value = '';
    clone.querySelector('[data-quantity]').value = 1;
    clone.querySelector('[data-subtotal]').textContent = formatMoney(0);
    items.appendChild(clone);
    clone.querySelector('[data-product]').focus();
  });

  form.addEventListener('input', updateTotals);
  form.addEventListener('change', updateTotals);
  form.addEventListener('click', (event) => {
    if (!event.target.matches('[data-remove]')) return;
    if (items.querySelectorAll('[data-row]').length > 1) {
      event.target.closest('[data-row]').remove();
      updateTotals();
    }
  });

  updateTotals();
  form.querySelector('[data-product]')?.focus();
}

const comboForm = document.querySelector('[data-combo-form]');

if (comboForm) {
  const comboItems = comboForm.querySelector('[data-combo-items]');
  const addComboItemButton = comboForm.querySelector('[data-add-combo-item]');

  addComboItemButton.addEventListener('click', () => {
    const firstRow = comboItems.querySelector('[data-combo-row]');
    const clone = firstRow.cloneNode(true);
    clone.querySelector('select').value = '';
    clone.querySelector('input').value = 1;
    comboItems.appendChild(clone);
    clone.querySelector('select').focus();
  });

  comboForm.addEventListener('click', (event) => {
    if (!event.target.matches('[data-remove-combo-item]')) return;
    if (comboItems.querySelectorAll('[data-combo-row]').length > 1) {
      event.target.closest('[data-combo-row]').remove();
    }
  });
}
