export function coreMarkup(className = "") {
  return `<div class="intelligence-core ${className}" aria-hidden="true">
    <svg viewBox="0 0 400 400" fill="none">
      <circle cx="200" cy="200" r="174" fill="currentColor" fill-opacity=".015"/>
      <g class="core-track"><circle cx="200" cy="200" r="183" stroke="currentColor" opacity=".14"/><circle cx="200" cy="200" r="176" stroke="currentColor" stroke-width="3" stroke-dasharray="1 9" opacity=".36"/>
        <path d="M200 17V29 M200 371V383 M17 200H29 M371 200H383" stroke="currentColor" stroke-width="2"/>
      </g>
      <g class="core-ring ring-outer"><circle cx="200" cy="200" r="160" stroke="currentColor" stroke-width="2" stroke-dasharray="126 22 3 13 38 52" opacity=".67"/><circle cx="200" cy="200" r="152" stroke="currentColor" stroke-dasharray="9 4" opacity=".13"/></g>
      <g class="core-ring ring-inner"><circle cx="200" cy="200" r="133" stroke="currentColor" stroke-width="5" stroke-dasharray="44 19 130 36" opacity=".32"/><circle cx="200" cy="200" r="124" stroke="currentColor" opacity=".22"/>
        <path d="M91 200h18 M291 200h18 M200 91v18 M200 291v18" stroke="currentColor" opacity=".55"/>
      </g>
      <g class="core-heart"><circle cx="200" cy="200" r="97" stroke="currentColor" opacity=".22"/><circle cx="200" cy="200" r="83" stroke="currentColor" stroke-width=".7" opacity=".38"/>
        <path d="M200 146 247 173v54l-47 27-47-27v-54z M200 160l35 20v40l-35 20-35-20v-40z" stroke="currentColor" stroke-width="1.5" opacity=".6"/>
        <path d="M200 176 221 188v24l-21 12-21-12v-24z" fill="currentColor" fill-opacity=".15" stroke="currentColor" stroke-width="2"/>
        <circle cx="200" cy="200" r="5" fill="currentColor"/>
      </g>
      <path d="M55 113H24v35 M345 287h31v-35 M287 55V24h-35 M113 345v31h35" stroke="currentColor" opacity=".35"/>
    </svg>
    <span class="core-coordinate coordinate-a">SIMO / INTELLIGENCE</span><span class="core-coordinate coordinate-b">LOCAL CONNECTION</span>
  </div>`;
}
