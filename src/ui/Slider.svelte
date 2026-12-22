<script lang="ts">
  /** A labelled slider with an editable numeric readout. */
  interface Props {
    label: string;
    value: number;
    min: number;
    max: number;
    step?: number;
    unit?: string;
    hint?: string;
    disabled?: boolean;
    digits?: number;
  }
  let { label, value = $bindable(), min, max, step = 1, unit = "", hint = "", disabled = false, digits = 0 }: Props = $props();

  function set(v: number) {
    if (!Number.isFinite(v)) return;
    value = Math.min(max, Math.max(min, v));
  }
  const pct = $derived(((value - min) / (max - min)) * 100);
</script>

<div class="slider" class:disabled>
  <div class="top">
    <span class="lbl">{label}</span>
    <span class="val">
      <input
        type="number"
        value={Number(value.toFixed(digits))}
        {min}
        {max}
        {step}
        {disabled}
        aria-label={label}
        onchange={(e) => set(parseFloat((e.target as HTMLInputElement).value))}
      />{#if unit}<span class="unit">{unit}</span>{/if}
    </span>
  </div>
  <input
    class="range"
    type="range"
    {min}
    {max}
    {step}
    {disabled}
    {value}
    style="--pct:{pct}%"
    aria-label={label}
    oninput={(e) => set(parseFloat((e.target as HTMLInputElement).value))}
  />
  {#if hint}<div class="hint">{hint}</div>{/if}
</div>

<style>
  .slider {
    margin: 0.55rem 0 0.75rem;
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
  }
  .lbl {
    color: var(--text);
  }
  .val {
    display: inline-flex;
    align-items: baseline;
    gap: 0.25em;
  }
  .val input {
    width: 4.2em;
    text-align: right;
    border: none;
    padding: 0;
    color: var(--text);
  }
  .unit {
    color: var(--muted);
    font-size: var(--f-2);
    min-width: 2.6em;
  }
  .hint {
    color: var(--muted);
    font-size: var(--f-2);
    margin-top: 0.1rem;
  }
  .disabled,
  :global(fieldset:disabled) .slider {
    opacity: 0.45;
  }
</style>
