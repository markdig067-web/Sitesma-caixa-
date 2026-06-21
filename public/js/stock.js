(function () {
  const priceInput = document.querySelector('[data-discount-price]');
  const percentInput = document.querySelector('[data-discount-percent]');
  const unitDiscountInput = document.querySelector('[data-discount-unit]');
  const costInput = document.querySelector('[data-discount-cost]');
  const result = document.querySelector('[data-discount-result]');

  if (!priceInput || !percentInput || !unitDiscountInput || !costInput || !result) return;

  const formatMoney = (value) =>
    Number(value || 0).toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL'
    });

  const calculateFromPercent = () => {
    const price = Number(priceInput.value || 0);
    const percent = Number(percentInput.value || 0);
    const discount = Math.min(price, price * (percent / 100));
    const cost = Math.max(0, price - discount);

    unitDiscountInput.value = discount.toFixed(2);
    costInput.value = cost.toFixed(2);
    result.textContent = `Desconto de revendedor: ${formatMoney(discount)} por unidade. Custo pago: ${formatMoney(cost)}.`;
  };

  const calculateFromUnitDiscount = () => {
    const price = Number(priceInput.value || 0);
    const discount = Math.min(price, Number(unitDiscountInput.value || 0));
    const percent = price > 0 ? (discount / price) * 100 : 0;
    const cost = Math.max(0, price - discount);

    percentInput.value = percent.toFixed(2);
    costInput.value = cost.toFixed(2);
    result.textContent = `Desconto de revendedor: ${percent.toFixed(2)}%. Custo pago: ${formatMoney(cost)}.`;
  };

  priceInput.addEventListener('input', calculateFromPercent);
  percentInput.addEventListener('input', calculateFromPercent);
  unitDiscountInput.addEventListener('input', calculateFromUnitDiscount);
})();
