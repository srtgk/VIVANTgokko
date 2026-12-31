import * as THREE from 'three';

/**
 * Shared uniforms updated once per frame across terrain, compound buildings,
 * wireframe edges, and pedestrian point cloud.
 */
export function createSharedScanUniforms() {
  return {
    uTime: { value: 0.0 },
    uScanOrigin: { value: new THREE.Vector2(0.0, 0.0) },
    uScanRadius: { value: 0.0 },
    uScanWidth: { value: 150.0 },
    uScanSpeed: { value: 1.0 },
    uScanIntensity: { value: 1.0 },
    uHeightScale: { value: 2.2 },
    uViewMode: { value: 0 }, // 0: NORMAL, 1: THERMAL, 2: WIRE_ONLY
    uTargetSonarOrigin: { value: new THREE.Vector3(0.0, 0.0, 0.0) },
    uTargetSonarRadius: { value: 0.0 },
    uTargetSonarAlpha: { value: 0.0 },
  };
}

const SCAN_GLSL_COMMON = /* glsl */ `
  uniform float uTime;
  uniform vec2 uScanOrigin;
  uniform float uScanRadius;
  uniform float uScanWidth;
  uniform float uScanSpeed;
  uniform float uScanIntensity;
  uniform float uHeightScale;
  uniform int uViewMode;
  uniform vec3 uTargetSonarOrigin;
  uniform float uTargetSonarRadius;
  uniform float uTargetSonarAlpha;

  struct ScanResult {
    float band;
    float edge;
    vec3 emissiveColor;
  };

  ScanResult computeScan(vec3 worldPos) {
    ScanResult res;
    res.band = 0.0;
    res.edge = 0.0;
    res.emissiveColor = vec3(0.0);

    if (uScanIntensity > 0.001) {
      float scanOrder = length(worldPos.xz - uScanOrigin) + worldPos.y * uHeightScale;
      float cycle = 1550.0;
      float posInCycle = mod(scanOrder, cycle);
      float head = mod(uScanRadius, cycle);
      float distBehind = mod(head - posInCycle + cycle, cycle);

      float band = exp(-distBehind * (3.6 / max(uScanWidth, 1.0))) * step(distBehind, uScanWidth);
      float edge = 1.0 - smoothstep(0.0, 10.0, distBehind);

      vec3 scanCol = (uViewMode == 1)
        ? mix(vec3(0.95, 0.30, 0.08), vec3(1.0, 0.92, 0.55), edge)
        : mix(vec3(0.05, 0.78, 0.92), vec3(0.92, 0.99, 1.0), edge);

      res.band = band * uScanIntensity;
      res.edge = edge * uScanIntensity;
      res.emissiveColor += scanCol * (band * 0.75 + edge * 1.45) * uScanIntensity;
    }

    // Target-originated sonar ring (TARGET_SONAR)
    if (uTargetSonarAlpha > 0.005) {
      float dTarget = length(worldPos.xz - uTargetSonarOrigin.xz);
      float ringDist = abs(dTarget - uTargetSonarRadius);
      float sonarWave = exp(-ringDist * 0.14) * step(ringDist, 28.0);
      vec3 sonarCol = (uViewMode == 1) ? vec3(1.0, 0.85, 0.35) : vec3(0.95, 0.99, 1.0);
      res.band = max(res.band, sonarWave * uTargetSonarAlpha);
      res.edge = max(res.edge, sonarWave * uTargetSonarAlpha);
      res.emissiveColor += sonarCol * sonarWave * uTargetSonarAlpha * 1.35;
    }

    return res;
  }
`;

export function createTerrainMaterial(sharedUniforms) {
  return new THREE.ShaderMaterial({
    uniforms: sharedUniforms,
    transparent: true,
    depthWrite: true,
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vWorldPos;
      ${SCAN_GLSL_COMMON}

      void main() {
        vec2 gMinor = abs(fract(vWorldPos.xz / 50.0 - 0.5) - 0.5) / fwidth(vWorldPos.xz / 50.0);
        float lineMinor = 1.0 - min(min(gMinor.x, gMinor.y), 1.0);

        vec2 gMajor = abs(fract(vWorldPos.xz / 250.0 - 0.5) - 0.5) / fwidth(vWorldPos.xz / 250.0);
        float lineMajor = 1.0 - min(min(gMajor.x, gMajor.y), 1.0);

        float contour = 1.0 - min(abs(fract(vWorldPos.y * 0.5 - 0.5) - 0.5) / max(fwidth(vWorldPos.y * 0.5), 0.001), 1.0);

        vec3 baseCol = (uViewMode == 1)
          ? vec3(0.025, 0.01, 0.012)
          : vec3(0.008, 0.016, 0.026);

        vec3 gridCol = (uViewMode == 1)
          ? vec3(0.55, 0.16, 0.05)
          : vec3(0.05, 0.38, 0.48);

        vec3 col = baseCol;
        col += gridCol * (lineMinor * 0.18 + lineMajor * 0.48);
        col += vec3(0.06, 0.42, 0.48) * contour * 0.16;

        float r = length(vWorldPos.xz);
        float radialAlpha = 1.0 - smoothstep(1040.0, 1240.0, r);

        ScanResult scan = computeScan(vWorldPos);
        col += scan.emissiveColor * 0.85;

        float alpha = (uViewMode == 2)
          ? clamp((lineMajor * 0.28 + contour * 0.18 + scan.band * 0.65) * radialAlpha, 0.0, 0.85)
          : clamp((0.86 + scan.band * 0.14) * radialAlpha, 0.0, 1.0);

        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

export function createBuildingFaceMaterial(sharedUniforms) {
  return new THREE.ShaderMaterial({
    uniforms: sharedUniforms,
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      attribute float aHeightNorm;
      attribute float aRoofFlag;
      varying vec3 vWorldPos;
      varying vec3 vNormalW;
      varying float vHeightNorm;
      varying float vRoofFlag;

      void main() {
        vHeightNorm = aHeightNorm;
        vRoofFlag = aRoofFlag;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vNormalW;
      varying float vHeightNorm;
      varying float vRoofFlag;
      ${SCAN_GLSL_COMMON}

      void main() {
        if (uViewMode == 2) {
          discard;
        }

        // Subtle architectural floor striations on walls
        float floorLine = 0.0;
        if (vRoofFlag < 0.5) {
          float fy = abs(fract(vWorldPos.y / 3.8 - 0.5) - 0.5) / max(fwidth(vWorldPos.y / 3.8), 0.001);
          floorLine = 1.0 - min(fy, 1.0);
        }

        // Canyon depth AO & silhouette rim light
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float rim = pow(1.0 - max(dot(normalize(vNormalW), viewDir), 0.0), 2.2);
        float canyonAO = mix(0.35, 1.0, clamp(vHeightNorm * 1.15, 0.0, 1.0));

        vec3 baseCol;
        if (uViewMode == 1) {
          vec3 cold = vec3(0.03, 0.04, 0.14);
          vec3 mid = vec3(0.45, 0.10, 0.04);
          vec3 hot = vec3(0.95, 0.65, 0.18);
          float heat = clamp(vHeightNorm * 0.85 + vRoofFlag * 0.15, 0.0, 1.0);
          baseCol = (heat < 0.5) ? mix(cold, mid, heat * 2.0) : mix(mid, hot, (heat - 0.5) * 2.0);
          baseCol = baseCol * 0.48 * canyonAO + vec3(0.9, 0.45, 0.12) * rim * 0.25;
        } else {
          // Cold cybernetic dark shell with canyon AO + rim silhouette
          baseCol = mix(vec3(0.006, 0.012, 0.022), vec3(0.018, 0.068, 0.105), vHeightNorm) * canyonAO;
          baseCol += vec3(0.05, 0.35, 0.48) * rim * 0.32;
          baseCol += vec3(0.04, 0.28, 0.36) * floorLine * 0.18;
        }

        ScanResult scan = computeScan(vWorldPos);
        vec3 finalCol = clamp(baseCol + scan.emissiveColor * 0.68, 0.0, 1.25);

        float alpha = (uViewMode == 1)
          ? clamp(0.44 + scan.band * 0.35, 0.0, 0.86)
          : clamp(0.30 + rim * 0.18 + scan.band * 0.38 + scan.edge * 0.25, 0.0, 0.90);
        gl_FragColor = vec4(finalCol, alpha);
      }
    `,
  });
}

export function createBuildingEdgeMaterial(sharedUniforms) {
  return new THREE.ShaderMaterial({
    uniforms: sharedUniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute float aHeightNorm;
      varying vec3 vWorldPos;
      varying float vHeightNorm;

      void main() {
        vHeightNorm = aHeightNorm;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying float vHeightNorm;
      ${SCAN_GLSL_COMMON}

      void main() {
        ScanResult scan = computeScan(vWorldPos);

        vec3 baseWire = (uViewMode == 1)
          ? mix(vec3(0.55, 0.18, 0.05), vec3(1.0, 0.78, 0.28), vHeightNorm)
          : mix(vec3(0.05, 0.42, 0.56), vec3(0.75, 0.96, 1.0), vHeightNorm);

        float distFade = 1.0 - smoothstep(650.0, 1450.0, length(cameraPosition - vWorldPos));
        vec3 col = clamp(baseWire + scan.emissiveColor * 1.35, 0.0, 1.4);
        float baseAlpha = (uViewMode == 2) ? 0.88 : 0.68;
        float alpha = clamp((baseAlpha + scan.band * 0.35 + scan.edge * 0.38) * (0.45 + 0.55 * distFade), 0.0, 1.0);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

export function createPedestrianMaterial(sharedUniforms) {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...sharedUniforms,
      uPedGain: { value: 1.0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute float aIntensity;
      attribute float aTier;
      uniform float uPedGain;
      varying vec3 vWorldPos;
      varying float vIntensity;
      varying float vTier;
      varying float vPointPx;
      void main() {
        vIntensity = aIntensity;
        vTier = aTier;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vec4 mvPos = viewMatrix * wp;
        // Target baseline size (1.0x): clamped 8.0..22.0px so non-target (0.40x) stays >=3.2px even at ALT 2000m+
        float targetPx = clamp(2400.0 / max(-mvPos.z, 24.0), 8.0, 22.0);
        float px = targetPx * max(aTier, 0.40) * (0.85 + 0.15 * uPedGain);
        gl_PointSize = px;
        vPointPx = px;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uPedGain;
      varying vec3 vWorldPos;
      varying float vIntensity;
      varying float vTier;
      varying float vPointPx;
      ${SCAN_GLSL_COMMON}

      void main() {
        vec2 cxy = 2.0 * gl_PointCoord - 1.0;
        float r2 = dot(cxy, cxy);
        if (r2 > 1.0) discard;
        float core = exp(-r2 * 2.6);

        // Subtle crowd micro-shimmer by world position & time
        float shimmer = 0.88 + 0.12 * sin(uTime * 3.8 + vWorldPos.x * 0.13 + vWorldPos.z * 0.11);

        // Inverse attenuation against point pixel size to avoid additive white-out blobs
        float sizeDamp = clamp(7.5 / max(vPointPx, 4.0), 0.38, 1.0);

        ScanResult scan = computeScan(vWorldPos);
        vec3 baseCol;
        if (uViewMode == 1) {
          baseCol = (vTier > 0.85)
            ? vec3(1.0, 0.98, 0.85)
            : (vTier > 0.55)
              ? vec3(1.0, 0.72, 0.22)
              : mix(vec3(0.90, 0.36, 0.06), vec3(1.0, 0.82, 0.40), vIntensity);
        } else {
          // Hierarchy: locked target (1.0) > WATCH_LIST (0.70) > general pedestrian (0.40)
          baseCol = (vTier > 0.85)
            ? vec3(1.0, 0.98, 0.98)
            : (vTier > 0.55)
              ? vec3(0.98, 0.78, 0.25)
              : mix(vec3(0.14, 0.74, 0.88), vec3(0.75, 0.96, 1.0), vIntensity);
        }

        // Clamp additive blow-out per view mode
        float modeScale = (uViewMode == 2) ? 0.72 : (uViewMode == 1) ? 0.78 : 0.86;
        vec3 col = clamp((baseCol * (0.68 + 0.62 * core) * shimmer * uPedGain * sizeDamp + scan.emissiveColor * 0.38) * modeScale, 0.0, 1.05);
        float tierAlpha = (vTier > 0.85) ? 0.98 : (vTier > 0.55) ? 0.85 : 0.62;
        float alpha = clamp((tierAlpha * (0.52 + 0.48 * core)) * uPedGain * sizeDamp * modeScale, 0.0, 0.92);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}
