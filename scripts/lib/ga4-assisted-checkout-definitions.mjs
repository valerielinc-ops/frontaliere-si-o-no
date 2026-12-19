/**
 * GA4 custom metrics for assisted_application_checkout_ready.
 * Metrics only: all 50 event dimension slots are in use. Use GA4's built-in
 * device category to distinguish mobile and desktop.
 */

function metric(parameterName, displayName, description) {
  return Object.freeze({
    parameterName,
    displayName,
    description: `assisted_application_checkout_ready: ${description}`,
    measurementUnit: 'MILLISECONDS',
  });
}

export const ASSISTED_CHECKOUT_GA4_CUSTOM_METRICS = Object.freeze([
  metric('ready_ms', 'Assisted checkout ready ms', 'ms dal clic sull offerta al modulo SumUp pronto'),
  metric('checkout_ms', 'Assisted checkout request ms', 'ms dalla richiesta del checkout al modulo SumUp pronto'),
  metric('function_ms', 'Assisted checkout function ms', 'ms della function che crea il checkout'),
]);
