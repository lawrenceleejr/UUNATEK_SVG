<script lang="ts">
  interface Props {
    label: string;
    value: number;
    unit?: string;
    min?: number;
    max?: number;
    step?: number;
    disabled?: boolean;
    title?: string;
  }
  let { label, value = $bindable(), unit = "", min, max, step = 1, disabled = false, title }: Props = $props();
  function change(e: Event) {
    const v = parseFloat((e.target as HTMLInputElement).value);
    if (!Number.isFinite(v)) return;
    let x = v;
    if (min != null) x = Math.max(min, x);
    if (max != null) x = Math.min(max, x);
    value = x;
  }
</script>

<label class="num" {title}>
  <span class="lbl">{label}</span>
  <input type="number" value={value} {min} {max} {step} {disabled} onchange={change} />
  {#if unit}<span class="unit">{unit}</span>{/if}
</label>

<style>
  .num {
    display: grid;
    grid-template-columns: 1fr 5.5em 2.6em;
    align-items: baseline;
    gap: 0.4em;
  }
  input {
    width: 100%;
    text-align: right;
  }
  .unit {
    color: var(--muted);
    font-size: var(--f-1);
  }
</style>
