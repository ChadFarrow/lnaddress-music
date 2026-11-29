// Color helpers for the Now Playing background. The colors come precomputed
// from /data/albums-with-colors.json; nothing extracts them in the browser.

export interface ColorPalette {
  primary: string;
  secondary: string;
  accent: string;
  background: string;
  text: string;
}

export interface ExtractedColors {
  dominant: string;
  palette: ColorPalette;
  isDark: boolean;
}

// Convert RGB to HSL
const rgbToHsl = (r: number, g: number, b: number) => {
  r /= 255;
  g /= 255;
  b /= 255;
  
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      case b: h = (r - g) / d + 4; break;
    }
    
    h /= 6;
  }
  
  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100)
  };
};

// Create a smooth gradient background from album art colors
export const createAlbumBackground = (colors: ExtractedColors): string => {
  const { dominant, palette } = colors;
  
  // Extract RGB values from dominant color
  const rgbMatch = dominant.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
  if (!rgbMatch) return palette.background;
  
  const [, r, g, b] = rgbMatch.map(Number);
  const hsl = rgbToHsl(r, g, b);
  
  // Smart lightness adjustment based on original color brightness
  const isLightColor = hsl.l > 60; // If lightness > 60%, it's a light color
  
  const gradient = isLightColor 
    ? // For light colors: reduce lightness to prevent blown-out whites
      `linear-gradient(135deg, 
        hsl(${hsl.h}, ${Math.min(100, hsl.s + 20)}%, ${Math.max(15, hsl.l - 25)}%) 0%, 
        hsl(${hsl.h}, ${hsl.s}%, ${Math.max(12, hsl.l - 30)}%) 25%, 
        hsl(${(hsl.h + 15) % 360}, ${Math.max(30, hsl.s - 10)}%, ${Math.max(10, hsl.l - 35)}%) 75%, 
        hsl(${(hsl.h + 30) % 360}, ${Math.max(20, hsl.s - 20)}%, ${Math.max(8, hsl.l - 40)}%) 100%)`
    : // For dark colors: boost lightness to make them visible
      `linear-gradient(135deg, 
        hsl(${hsl.h}, ${Math.min(100, hsl.s + 20)}%, ${Math.max(35, hsl.l - 5)}%) 0%, 
        hsl(${hsl.h}, ${hsl.s}%, ${Math.max(30, hsl.l - 10)}%) 25%, 
        hsl(${(hsl.h + 15) % 360}, ${Math.max(30, hsl.s - 10)}%, ${Math.max(25, hsl.l - 15)}%) 75%, 
        hsl(${(hsl.h + 30) % 360}, ${Math.max(20, hsl.s - 20)}%, ${Math.max(20, hsl.l - 20)}%) 100%)`;
  
  return gradient;
};

// Create a subtle overlay for better text readability
export const createTextOverlay = (colors: ExtractedColors): string => {
  const { isDark } = colors;
  
  if (isDark) {
    return 'linear-gradient(to bottom, rgba(0,0,0,0.3) 0%, rgba(0,0,0,0.1) 50%, rgba(0,0,0,0.3) 100%)';
  } else {
    return 'linear-gradient(to bottom, rgba(255,255,255,0.1) 0%, rgba(255,255,255,0.05) 50%, rgba(255,255,255,0.1) 100%)';
  }
};

// Create button styles that complement the extracted colors
export const createButtonStyles = (colors: ExtractedColors) => {
  const { dominant, palette, isDark } = colors;
  
  // Extract RGB values from dominant color
  const rgbMatch = dominant.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
  if (!rgbMatch) {
    return {
      background: 'rgba(255, 255, 255, 0.1)',
      border: 'rgba(255, 255, 255, 0.2)',
      hoverBackground: 'rgba(255, 255, 255, 0.2)',
      hoverBorder: 'rgba(255, 255, 255, 0.3)',
    };
  }
  
  const [, r, g, b] = rgbMatch.map(Number);
  
  // Create complementary button colors based on the dominant color
  if (isDark) {
    // For dark backgrounds, use lighter, semi-transparent versions
    return {
      background: `rgba(${Math.min(255, r + 40)}, ${Math.min(255, g + 40)}, ${Math.min(255, b + 40)}, 0.15)`,
      border: `rgba(${Math.min(255, r + 60)}, ${Math.min(255, g + 60)}, ${Math.min(255, b + 60)}, 0.3)`,
      hoverBackground: `rgba(${Math.min(255, r + 60)}, ${Math.min(255, g + 60)}, ${Math.min(255, b + 60)}, 0.25)`,
      hoverBorder: `rgba(${Math.min(255, r + 80)}, ${Math.min(255, g + 80)}, ${Math.min(255, b + 80)}, 0.4)`,
    };
  } else {
    // For light backgrounds, use darker, semi-transparent versions
    return {
      background: `rgba(${Math.max(0, r - 20)}, ${Math.max(0, g - 20)}, ${Math.max(0, b - 20)}, 0.2)`,
      border: `rgba(${Math.max(0, r - 40)}, ${Math.max(0, g - 40)}, ${Math.max(0, b - 40)}, 0.3)`,
      hoverBackground: `rgba(${Math.max(0, r - 30)}, ${Math.max(0, g - 30)}, ${Math.max(0, b - 30)}, 0.3)`,
      hoverBorder: `rgba(${Math.max(0, r - 50)}, ${Math.max(0, g - 50)}, ${Math.max(0, b - 50)}, 0.4)`,
    };
  }
};
