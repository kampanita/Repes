import { useState, useEffect, useCallback, useMemo, useRef, type FormEvent } from 'react';
import { MapContainer, TileLayer, Marker, Popup, useMapEvents, Polyline, Polygon, useMap, Circle, Tooltip, LayersControl } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import repeatersData from './data/repeaters.json';
import { 
  Radio, 
  MapPin, 
  Filter, 
  Info, 
  Maximize2, 
  Navigation, 
  Layers,
  ChevronRight,
  ChevronLeft,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Search,
  List,
  Map as MapIcon,
  PlusCircle,
  ArrowUpDown,
  ExternalLink,
  Send
} from 'lucide-react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

// Utility for tailwind classes
function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Fix Leaflet default icon issue
import icon from 'leaflet/dist/images/marker-icon.png';
import iconShadow from 'leaflet/dist/images/marker-shadow.png';

let DefaultIcon = L.icon({
  iconUrl: icon,
  shadowUrl: iconShadow,
  iconSize: [25, 41],
  iconAnchor: [12, 41],
});
L.Marker.prototype.options.icon = DefaultIcon;

// Custom Icons for VHF/UHF
const createCustomIcon = (color: string) => {
  return L.divIcon({
    className: 'custom-div-icon',
    html: `<div style="background-color: ${color}; width: 30px; height: 30px; border-radius: 50%; border: 3px solid white; display: flex; align-items: center; justify-content: center; box-shadow: 0 2px 5px rgba(0,0,0,0.3);">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.4"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.4"/><path d="M19.1 4.9C23 8.8 23 15.2 19.1 19.1"/></svg>
          </div>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    popupAnchor: [0, -15]
  });
};

const vhfIcon = createCustomIcon('#2563eb'); // Blue
const uhfIcon = createCustomIcon('#dc2626'); // Red
const userIcon = L.divIcon({
  className: 'user-icon',
  html: `<div style="background-color: #10b981; width: 24px; height: 24px; border-radius: 50%; border: 3px solid white; box-shadow: 0 2px 5px rgba(0,0,0,0.3);"></div>`,
  iconSize: [24, 24],
  iconAnchor: [12, 12]
});

interface Repeater {
  id: string;
  callsign: string;
  location_name: string;
  frequency_rx: string;
  frequency_tx: string;
  offset: string;
  tone_tx: string;
  tone_rx: string;
  lat: number;
  lng: number;
  band: 'VHF' | 'UHF';
  altitude: number;
}

interface ElevationPoint {
  lat: number;
  lng: number;
  elevation: number;
}

type SortKey = 'callsign' | 'frequency_rx' | 'frequency_tx' | 'band' | 'altitude';

export default function App() {
  const [repeaters, setRepeaters] = useState<Repeater[]>([]);
  const [filter, setFilter] = useState<'ALL' | 'VHF' | 'UHF'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [view, setView] = useState<'MAP' | 'LIST'>('MAP');
  const [sortKey, setSortKey] = useState<SortKey>('callsign');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  
  const [selectedRepeater, setSelectedRepeater] = useState<Repeater | null>(null);
  const [userLocation, setUserLocation] = useState<[number, number] | null>(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [losStatus, setLosStatus] = useState<'IDLE' | 'LOADING' | 'CLEAR' | 'BLOCKED'>('IDLE');
  const losCalculatingRef = useRef(false);
  const [losPoints, setLosPoints] = useState<ElevationPoint[]>([]);
  const [userElevation, setUserElevation] = useState<number | null>(null);
  const [coverage4W, setCoverage4W] = useState<[number, number][]>([]);
  const [coverage10W, setCoverage10W] = useState<[number, number][]>([]);
  const [userCoverage4W, setUserCoverage4W] = useState<[number, number][]>([]);
  const [userCoverage10W, setUserCoverage10W] = useState<[number, number][]>([]);
  const [isCalculatingCoverage, setIsCalculatingCoverage] = useState(false);
  const [showCoverage, setShowCoverage] = useState(false);
  const [rateLimitError, setRateLimitError] = useState(false);
  const calculatingRef = useRef(false);
  const elevationCache = useRef<Map<string, number>>(new Map());
  const lastFetchTimeRef = useRef<number>(0);
  const fetchLockRef = useRef<Promise<void>>(Promise.resolve());

  // Load cache from localStorage on mount
  useEffect(() => {
    try {
      const savedCache = localStorage.getItem('elevation_cache_v1');
      if (savedCache) {
        const parsed = JSON.parse(savedCache);
        elevationCache.current = new Map(Object.entries(parsed));
      }
    } catch (e) {
      console.warn("Failed to load elevation cache", e);
    }
  }, []);

  // Save cache to localStorage periodically
  useEffect(() => {
    const interval = setInterval(() => {
      if (elevationCache.current.size > 0) {
        try {
          const obj = Object.fromEntries(elevationCache.current);
          localStorage.setItem('elevation_cache_v1', JSON.stringify(obj));
        } catch (e) {
          // If quota exceeded, clear some old entries or just ignore
        }
      }
    }, 10000);
    return () => clearInterval(interval);
  }, []);

  const fetchWithRateLimit = async (lats: string, lngs: string) => {
    // Wait for any previous fetch to finish
    await fetchLockRef.current;

    // Ensure at least 5 seconds between batches (increased from 3s)
    const now = Date.now();
    const timeSinceLastFetch = now - lastFetchTimeRef.current;
    if (timeSinceLastFetch < 5000) {
      await new Promise(resolve => setTimeout(resolve, 5000 - timeSinceLastFetch));
    }

    const executeFetch = async (retryCount = 0): Promise<any> => {
      try {
        lastFetchTimeRef.current = Date.now();
        const res = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lngs}`);
        
        if (res.status === 429) {
          setRateLimitError(true);
          if (retryCount < 4) { // Increased retries
            const waitTime = Math.pow(2, retryCount) * 5000; // Increased backoff
            await new Promise(resolve => setTimeout(resolve, waitTime));
            return executeFetch(retryCount + 1);
          }
          throw new Error("Elevation API rate limit exceeded after retries");
        }
        
        setRateLimitError(false);
        if (!res.ok) throw new Error(`Elevation API error: ${res.statusText}`);
        return await res.json();
      } catch (error) {
        if (retryCount < 2) {
          await new Promise(resolve => setTimeout(resolve, 3000));
          return executeFetch(retryCount + 1);
        }
        throw error;
      }
    };

    const fetchPromise = executeFetch();
    fetchLockRef.current = fetchPromise.then(() => {}).catch(() => {});
    return fetchPromise;
  };

  // Suggestion Form State
  const [isSuggestionModalOpen, setIsSuggestionModalOpen] = useState(false);
  const [isAdminModalOpen, setIsAdminModalOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [suggestionForm, setSuggestionForm] = useState({
    callsign: '',
    location_name: '',
    frequency_rx: '',
    frequency_tx: '',
    offset: '',
    tone_tx: '',
    tone_rx: '',
    band: 'VHF' as 'VHF' | 'UHF',
    lat: '',
    lng: '',
    altitude: ''
  });
  const [suggestionStatus, setSuggestionStatus] = useState<'IDLE' | 'SENDING' | 'SUCCESS' | 'ERROR'>('IDLE');

  // Load data
  useEffect(() => {
    setRepeaters(repeatersData as Repeater[]);
  }, []);

  const fetchSuggestions = useCallback(async () => {
    try {
      const res = await fetch('/api/suggestions');
      const data = await res.json();
      setSuggestions(data);
    } catch (error) {
      console.error('Error fetching suggestions:', error);
    }
  }, []);

  useEffect(() => {
    if (isAdminModalOpen) {
      fetchSuggestions();
    }
  }, [isAdminModalOpen, fetchSuggestions]);

  // Filtered and Sorted Data
  const filteredAndSortedRepeaters = useMemo(() => {
    let result = repeaters.filter(r => {
      const matchesFilter = filter === 'ALL' || r.band === filter;
      const matchesSearch = 
        r.callsign.toLowerCase().includes(searchQuery.toLowerCase()) ||
        r.location_name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        r.frequency_rx.includes(searchQuery) ||
        r.frequency_tx.includes(searchQuery);
      return matchesFilter && matchesSearch;
    });

    result.sort((a, b) => {
      let valA = a[sortKey];
      let valB = b[sortKey];

      if (typeof valA === 'string' && typeof valB === 'string') {
        return sortOrder === 'asc' 
          ? valA.localeCompare(valB) 
          : valB.localeCompare(valA);
      }
      
      if (typeof valA === 'number' && typeof valB === 'number') {
        return sortOrder === 'asc' ? valA - valB : valB - valA;
      }

      return 0;
    });

    return result;
  }, [repeaters, filter, searchQuery, sortKey, sortOrder]);

  // LOS Calculation
  const calculateLOS = useCallback(async (repeater: Repeater, userPos: [number, number]) => {
    if (losCalculatingRef.current) return;
    losCalculatingRef.current = true;
    setLosStatus('LOADING');
    setLosPoints([]);

    const numPoints = 15;
    const points: { lat: number; lng: number }[] = [];

    for (let i = 0; i <= numPoints; i++) {
      const fraction = i / numPoints;
      const lat = repeater.lat + (userPos[0] - repeater.lat) * fraction;
      const lng = repeater.lng + (userPos[1] - repeater.lng) * fraction;
      points.push({ lat, lng });
    }

    try {
      const elevationData: ElevationPoint[] = [];
      const pointsToFetch: { idx: number; lat: number; lng: number }[] = [];

      points.forEach((p, i) => {
        const key = `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
        if (elevationCache.current.has(key)) {
          elevationData[i] = { ...p, elevation: elevationCache.current.get(key)! };
        } else {
          pointsToFetch.push({ idx: i, lat: p.lat, lng: p.lng });
        }
      });

      if (pointsToFetch.length > 0) {
        const lats = pointsToFetch.map(p => p.lat.toFixed(5)).join(',');
        const lngs = pointsToFetch.map(p => p.lng.toFixed(5)).join(',');
        
        const data = await fetchWithRateLimit(lats, lngs);
        
        if (data && data.elevation) {
          data.elevation.forEach((elev: number, i: number) => {
            const originalIdx = pointsToFetch[i].idx;
            elevationData[originalIdx] = { ...points[originalIdx], elevation: elev };
            const key = `${pointsToFetch[i].lat.toFixed(4)},${pointsToFetch[i].lng.toFixed(4)}`;
            elevationCache.current.set(key, elev);
          });
        }
      }

      setLosPoints(elevationData);
      const userElev = elevationData[numPoints]?.elevation || 0;
      setUserElevation(userElev);

      const startAlt = (repeater.altitude || 0) + 10;
      const endAlt = userElev + 2;
      
      let isBlocked = false;
      for (let i = 1; i < numPoints; i++) {
        const fraction = i / numPoints;
        const lineAlt = startAlt + (endAlt - startAlt) * fraction;
        if (elevationData[i] && elevationData[i].elevation > lineAlt) {
          isBlocked = true;
          break;
        }
      }

      setLosStatus(isBlocked ? 'BLOCKED' : 'CLEAR');
    } catch (error) {
      console.error('Error calculating LOS:', error);
      setLosStatus('IDLE');
    } finally {
      losCalculatingRef.current = false;
    }
  }, []);

  const calculateCoverage = useCallback(async (lat: number, lng: number, target: 'REPEATER' | 'USER' = 'REPEATER') => {
    if (calculatingRef.current) return;
    
    calculatingRef.current = true;
    setIsCalculatingCoverage(true);
    
    if (target === 'REPEATER') {
      setCoverage4W([]);
      setCoverage10W([]);
    } else {
      setUserCoverage4W([]);
      setUserCoverage10W([]);
    }

    try {
      // Very conservative sampling to avoid rate limits
      const directions = 8; // Reduced from 12
      const dists = [2, 5, 10, 25, 50, 80]; // Reduced from 8 steps
      const angles = Array.from({ length: directions }, (_, i) => (i * 360) / directions);
      
      // Prepare all points for batch elevation request
      const allPoints: { lat: number; lng: number; dist: number; angle: number }[] = [];
      angles.forEach(angle => {
        dists.forEach(dist => {
          const p = destinationPoint(lat, lng, dist, angle);
          allPoints.push({ ...p, dist, angle });
        });
      });

      const allCoords = [{ lat, lng }, ...allPoints];
      const allElevations: number[] = new Array(allCoords.length).fill(0);
      const pointsToFetch: { idx: number; lat: number; lng: number }[] = [];

      // Check cache first
      allCoords.forEach((p, idx) => {
        const key = `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
        if (elevationCache.current.has(key)) {
          allElevations[idx] = elevationCache.current.get(key)!;
        } else {
          pointsToFetch.push({ idx, lat: p.lat, lng: p.lng });
        }
      });

      if (pointsToFetch.length > 0) {
        // Batch fetch ONLY missing elevations
        const batchSize = 50; // More conservative batch size
        for (let i = 0; i < pointsToFetch.length; i += batchSize) {
          const chunk = pointsToFetch.slice(i, i + batchSize);
          const lats = chunk.map(p => p.lat.toFixed(5)).join(',');
          const lngs = chunk.map(p => p.lng.toFixed(5)).join(',');
          
          const data = await fetchWithRateLimit(lats, lngs);
          
          if (data && data.elevation) {
            data.elevation.forEach((elev: number, idx: number) => {
              const originalIdx = chunk[idx].idx;
              allElevations[originalIdx] = elev;
              const key = `${chunk[idx].lat.toFixed(4)},${chunk[idx].lng.toFixed(4)}`;
              elevationCache.current.set(key, elev);
            });
          }
        }
      }
      
      // Find repeater altitude if target is REPEATER
      let antennaH = 2.0; // User height (2m)
      if (target === 'REPEATER') {
        antennaH = 30; // Repeater tower height (30m)
      }

      const centerElev = (allElevations[0] || 0) + antennaH; 
      const elevations = allElevations.slice(1);
      
      const points4W: [number, number][] = [];
      const points10W: [number, number][] = [];

      // Process each direction
      for (let i = 0; i < directions; i++) {
        let lastClear4W: [number, number] = [lat, lng];
        let lastClear10W: [number, number] = [lat, lng];
        
        const directionPointsIdx = Array.from({ length: dists.length }, (_, j) => i * dists.length + j);

        for (let j = 0; j < dists.length; j++) {
          const currentIdx = directionPointsIdx[j];
          const currentDist = dists[j];
          const currentPoint = allPoints[currentIdx];
          // Target height: 2m for a person/car
          const currentTargetH = elevations[currentIdx] + 2; 

          // Check if the path from center to THIS distance is clear
          let isPathClear = true;
          for (let k = 0; k < j; k++) {
            const prevIdx = directionPointsIdx[k];
            const prevDist = dists[k];
            const prevElev = elevations[prevIdx];
            
            // Height of the LOS line at the previous point's distance
            const lineH = centerElev + (currentTargetH - centerElev) * (prevDist / currentDist);
            
            // Terrain blocking with 1.0m margin (diffraction/refraction)
            if (prevElev > lineH + 1.0) {
              isPathClear = false;
              break;
            }
          }

          if (isPathClear) {
            // Differentiated limits for Repeater vs User
            const limit4W = target === 'REPEATER' ? 35 : 8;
            const limit10W = target === 'REPEATER' ? 70 : 20;

            if (currentDist <= limit4W) lastClear4W = [currentPoint.lat, currentPoint.lng];
            if (currentDist <= limit10W) lastClear10W = [currentPoint.lat, currentPoint.lng];
          } else {
            // If blocked at this distance, it stays blocked for further distances in this direction
            break; 
          }
        }
        points4W.push(lastClear4W);
        points10W.push(lastClear10W);
      }

      if (target === 'REPEATER') {
        setCoverage4W(points4W);
        setCoverage10W(points10W);
      } else {
        setUserCoverage4W(points4W);
        setUserCoverage10W(points10W);
      }
    } catch (error) {
      console.error("Error calculating coverage:", error);
    } finally {
      setIsCalculatingCoverage(false);
      calculatingRef.current = false;
    }
  }, [repeaters]);

  function destinationPoint(lat: number, lng: number, distance: number, bearing: number) {
    const R = 6371; // Earth radius in km
    const ad = distance / R;
    const la1 = (lat * Math.PI) / 180;
    const lo1 = (lng * Math.PI) / 180;
    const brg = (bearing * Math.PI) / 180;

    const la2 = Math.asin(Math.sin(la1) * Math.cos(ad) + Math.cos(la1) * Math.sin(ad) * Math.cos(brg));
    const lo2 = lo1 + Math.atan2(Math.sin(brg) * Math.sin(ad) * Math.cos(la1), Math.cos(ad) - Math.sin(la1) * Math.sin(la2));

    return {
      lat: (la2 * 180) / Math.PI,
      lng: (lo2 * 180) / Math.PI
    };
  }

  function calculateDistance(lat1: number, lon1: number, lat2: number, lon2: number) {
    const R = 6371; // Radius of the earth in km
    const dLat = (lat2 - lat1) * (Math.PI / 180);
    const dLon = (lon2 - lon1) * (Math.PI / 180);
    const a = 
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * (Math.PI / 180)) * Math.cos(lat2 * (Math.PI / 180)) * 
      Math.sin(dLon / 2) * Math.sin(dLon / 2); 
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)); 
    return R * c; // Distance in km
  }

  const clickTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Map click handler
  const MapEvents = () => {
    useMapEvents({
      click(e) {
        if (clickTimeoutRef.current) clearTimeout(clickTimeoutRef.current);
        
        const pos: [number, number] = [e.latlng.lat, e.latlng.lng];
        setUserLocation(pos);
        
        clickTimeoutRef.current = setTimeout(() => {
          // Calculate user's own coverage when clicking the map (only if enabled)
          if (showCoverage) {
            calculateCoverage(pos[0], pos[1], 'USER');
          }
          
          if (selectedRepeater) {
            calculateLOS(selectedRepeater, pos);
          }
        }, 1000); // 1000ms debounce
      },
    });
    return null;
  };

  const MapController = ({ repeater, userPos }: { repeater: Repeater | null, userPos: [number, number] | null }) => {
    const map = useMap();
    useEffect(() => {
      if (repeater && userPos) {
        const bounds = L.latLngBounds([userPos, [repeater.lat, repeater.lng]]);
        map.flyToBounds(bounds, { padding: [50, 50], duration: 1.5, maxZoom: 12 });
      } else if (repeater) {
        map.flyTo([repeater.lat, repeater.lng], 11, { duration: 1.5 });
      } else if (userPos) {
        map.flyTo(userPos, 11, { duration: 1.5 });
      }
    }, [repeater, userPos, map]);
    return null;
  };

  const handleGeolocate = () => {
    if ("geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition((position) => {
        const { latitude, longitude } = position.coords;
        const pos: [number, number] = [latitude, longitude];
        setUserLocation(pos);
        if (showCoverage) {
          calculateCoverage(latitude, longitude, 'USER');
        }
        if (selectedRepeater) {
          calculateLOS(selectedRepeater, pos);
        }
      });
    }
  };

  const handleRepeaterSelect = (repeater: Repeater) => {
    setSelectedRepeater(repeater);
    setView('MAP');
    if (showCoverage) {
      calculateCoverage(repeater.lat, repeater.lng, 'REPEATER');
    }
    if (userLocation) {
      calculateLOS(repeater, userLocation);
    }
  };

  // Trigger coverage calculation when toggle is turned on
  useEffect(() => {
    if (showCoverage) {
      if (selectedRepeater) {
        calculateCoverage(selectedRepeater.lat, selectedRepeater.lng, 'REPEATER');
      }
      if (userLocation) {
        calculateCoverage(userLocation[0], userLocation[1], 'USER');
      }
    } else {
      // Clear coverage polygons when turned off
      setCoverage4W([]);
      setCoverage10W([]);
      setUserCoverage4W([]);
      setUserCoverage10W([]);
    }
  }, [showCoverage, selectedRepeater, userLocation, calculateCoverage]);

  const clearElevationCache = () => {
    elevationCache.current.clear();
    localStorage.removeItem('elevation_cache_v1');
    alert('Caché de elevación borrada correctamente.');
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortKey(key);
      setSortOrder('asc');
    }
  };

  const handleSuggestionSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSuggestionStatus('SENDING');
    
    try {
      const response = await fetch('/api/suggestions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(suggestionForm),
      });

      if (!response.ok) throw new Error('Failed to send suggestion');

      setSuggestionStatus('SUCCESS');
      setTimeout(() => {
        setIsSuggestionModalOpen(false);
        setSuggestionStatus('IDLE');
        setSuggestionForm({
          callsign: '',
          location_name: '',
          frequency_rx: '',
          frequency_tx: '',
          offset: '',
          tone_tx: '',
          tone_rx: '',
          band: 'VHF',
          lat: '',
          lng: '',
          altitude: ''
        });
      }, 2000);
    } catch (error) {
      console.error('Error submitting suggestion:', error);
      setSuggestionStatus('ERROR');
    }
  };

  return (
    <div className="flex h-screen w-full bg-stone-100 font-sans text-stone-900 overflow-hidden relative">
      {/* Sidebar / Drawer */}
      <aside 
        className={cn(
          "fixed inset-y-0 left-0 z-[2000] w-80 bg-white border-r border-stone-200 transition-transform duration-300 ease-in-out shadow-2xl md:shadow-none flex flex-col",
          isSidebarOpen ? "translate-x-0" : "-translate-x-full",
          "md:relative md:translate-x-0",
          !isSidebarOpen && "md:hidden"
        )}
      >
        {/* Mobile Close Button */}
        <button 
          onClick={() => setIsSidebarOpen(false)}
          className="md:hidden absolute top-4 right-4 p-2 text-stone-400 hover:text-stone-600 rounded-full hover:bg-stone-100 transition-all"
        >
          <X size={20} />
        </button>

        <div className="p-6 border-b border-stone-100 bg-stone-50/50">
          <div className="flex items-center gap-3 mb-6">
            <div className="p-2.5 bg-blue-600 rounded-xl text-white shadow-lg shadow-blue-200">
              <Radio size={24} />
            </div>
            <div>
              <h1 className="font-black text-xl leading-tight tracking-tight text-stone-900">Radio Repeaters</h1>
              <p className="text-[10px] font-bold text-blue-600 uppercase tracking-widest">Euskadi & Burgos</p>
            </div>
          </div>

          <div className="space-y-4">
            {/* Search Bar */}
            <div className="space-y-2">
              <label className="text-[10px] font-black uppercase tracking-widest text-stone-400 ml-1">Buscador</label>
              <div className="relative group">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400 group-focus-within:text-blue-500 transition-colors" size={16} />
                <input 
                  type="text" 
                  placeholder="Indicativo, monte, freq..." 
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-10 pr-4 py-2.5 bg-stone-100 border-none rounded-xl text-sm focus:ring-2 focus:ring-blue-500 transition-all outline-none"
                />
              </div>
            </div>

            {/* Band Filter */}
            <div className="space-y-2">
              <label className="text-[10px] font-black uppercase tracking-widest text-stone-400 ml-1">Filtro de Banda</label>
              <div className="flex bg-stone-100 p-1 rounded-xl">
                {(['ALL', 'VHF', 'UHF'] as const).map((b) => (
                  <button
                    key={b}
                    onClick={() => setFilter(b)}
                    className={cn(
                      "flex-1 py-2 text-[10px] font-black rounded-lg transition-all",
                      filter === b ? "bg-white text-blue-600 shadow-sm" : "text-stone-500 hover:text-stone-700"
                    )}
                  >
                    {b === 'ALL' ? 'TODAS' : b}
                  </button>
                ))}
              </div>
            </div>

            {/* View Toggle */}
            <div className="space-y-2">
              <label className="text-[10px] font-black uppercase tracking-widest text-stone-400 ml-1">Vista</label>
              <div className="flex gap-2">
                <button 
                  onClick={() => setView('MAP')}
                  className={cn(
                    "flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl text-xs font-bold transition-all border",
                    view === 'MAP' ? "bg-blue-600 text-white border-blue-600 shadow-md shadow-blue-100" : "bg-white text-stone-600 border-stone-200 hover:bg-stone-50"
                  )}
                >
                  <MapIcon size={14} /> Mapa
                </button>
                <button 
                  onClick={() => setView('LIST')}
                  className={cn(
                    "flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl text-xs font-bold transition-all border",
                    view === 'LIST' ? "bg-blue-600 text-white border-blue-600 shadow-md shadow-blue-100" : "bg-white text-stone-600 border-stone-200 hover:bg-stone-50"
                  )}
                >
                  <List size={14} /> Lista
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Coverage Toggle */}
        <div className="px-4 mb-4">
          <div className="bg-stone-100 p-4 rounded-2xl border border-stone-200">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <Layers size={16} className="text-stone-500" />
                <span className="text-xs font-bold text-stone-700">Mapa de Cobertura</span>
              </div>
              <button 
                onClick={() => setShowCoverage(!showCoverage)}
                className={`w-10 h-5 rounded-full transition-all relative ${showCoverage ? 'bg-blue-600' : 'bg-stone-300'}`}
              >
                <div className={`absolute top-1 w-3 h-3 bg-white rounded-full transition-all ${showCoverage ? 'left-6' : 'left-1'}`} />
              </button>
            </div>
            <p className="text-[10px] text-stone-500 leading-relaxed">
              Activa para ver el área estimada de alcance. Requiere datos de elevación (puede ser lento).
            </p>
          </div>
        </div>

        {/* Sidebar List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-stone-50/30">
          <div className="flex items-center justify-between px-1 mb-2">
            <span className="text-[10px] font-black uppercase tracking-widest text-stone-400">Resultados</span>
            <span className="text-[10px] font-bold text-stone-500 bg-stone-100 px-2 py-0.5 rounded-full">{filteredAndSortedRepeaters.length}</span>
          </div>
          {filteredAndSortedRepeaters.length > 0 ? (
            filteredAndSortedRepeaters.map((r) => (
              <button
                key={r.id}
                onClick={() => {
                  handleRepeaterSelect(r);
                  if (window.innerWidth < 768) setIsSidebarOpen(false);
                }}
                className={cn(
                  "w-full text-left p-4 rounded-2xl border transition-all group",
                  selectedRepeater?.id === r.id 
                    ? "bg-blue-50 border-blue-200 ring-1 ring-blue-100" 
                    : "bg-white border-stone-100 hover:border-stone-200 hover:shadow-sm"
                )}
              >
                <div className="flex justify-between items-start mb-1">
                  <span className={cn(
                    "font-black text-sm transition-colors",
                    selectedRepeater?.id === r.id ? "text-blue-700" : "text-stone-900 group-hover:text-blue-600"
                  )}>{r.callsign}</span>
                  <span className={cn(
                    "text-[9px] font-black px-1.5 py-0.5 rounded-md",
                    r.band === 'VHF' ? "bg-blue-100 text-blue-700" : "bg-red-100 text-red-700"
                  )}>{r.band}</span>
                </div>
                <p className="text-[11px] font-bold text-stone-500 truncate">{r.location_name}</p>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-mono font-bold">
                  <div className="flex items-center gap-1 text-blue-600">
                    <span className="text-stone-400 font-sans text-[8px] uppercase">RX</span>
                    <span>{r.frequency_rx}</span>
                  </div>
                  <div className="flex items-center gap-1 text-stone-600">
                    <span className="text-stone-400 font-sans text-[8px] uppercase">TX</span>
                    <span>{r.frequency_tx}</span>
                  </div>
                  <div className="flex items-center gap-1 text-stone-500">
                    <span className="text-stone-400 font-sans text-[8px] uppercase">T</span>
                    <span>{r.tone_rx}/{r.tone_tx}</span>
                  </div>
                </div>
              </button>
            ))
          ) : (
            <div className="text-center py-10">
              <Search size={32} className="mx-auto text-stone-300 mb-2" />
              <p className="text-sm text-stone-500 font-medium">No se encontraron repetidores</p>
            </div>
          )}
        </div>

        {/* Suggestion Button */}
        <div className="p-4 bg-stone-50 border-t border-stone-100 space-y-2">
          <button 
            onClick={() => setIsSuggestionModalOpen(true)}
            className="w-full flex items-center justify-center gap-2 py-3 bg-white border border-stone-200 rounded-xl text-xs font-bold text-stone-700 hover:bg-stone-100 transition-all active:scale-[0.98]"
          >
            <PlusCircle size={16} className="text-blue-600" /> Sugerir Repetidor
          </button>
          <button 
            onClick={() => setIsAdminModalOpen(true)}
            className="w-full flex items-center justify-center gap-2 py-2 text-[10px] font-bold text-stone-400 hover:text-stone-600 transition-all"
          >
            <Layers size={12} /> Ver Sugerencias (Admin)
          </button>
          <button 
            onClick={clearElevationCache}
            className="w-full flex items-center justify-center gap-2 py-1 text-[9px] font-medium text-stone-300 hover:text-stone-500 transition-all"
          >
            Borrar Caché de Elevación
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 relative h-full overflow-hidden bg-stone-50">
        {/* Overlay for mobile when sidebar is open */}
        {isSidebarOpen && (
          <div 
            className="md:hidden fixed inset-0 bg-stone-900/20 backdrop-blur-[2px] z-[1001] animate-in fade-in"
            onClick={() => setIsSidebarOpen(false)}
          />
        )}

        {/* Top Floating Controls */}
        <div className="absolute top-4 left-4 right-4 z-[1001] flex items-center justify-between pointer-events-none">
          <div className="flex gap-2 pointer-events-auto">
            <button 
              onClick={() => setIsSidebarOpen(!isSidebarOpen)}
              className="bg-white p-3 rounded-2xl shadow-xl border border-stone-200 hover:bg-stone-50 transition-all active:scale-95 flex items-center justify-center"
            >
              {isSidebarOpen ? <ChevronLeft size={20} /> : <ChevronRight size={20} />}
            </button>
            <button 
              onClick={handleGeolocate}
              className="bg-white p-3 rounded-2xl shadow-xl border border-stone-200 hover:bg-stone-50 transition-all text-blue-600 active:scale-95 flex items-center justify-center"
              title="Mi ubicación"
            >
              <Navigation size={20} />
            </button>
          </div>
        </div>

        {/* Rate Limit Warning */}
        {rateLimitError && (
          <div className="absolute bottom-20 left-1/2 -translate-x-1/2 z-[1002] bg-amber-50 border border-amber-200 p-3 rounded-xl shadow-lg flex items-center gap-3 animate-in fade-in slide-in-from-bottom-4">
            <AlertCircle className="text-amber-600" size={20} />
            <div className="text-xs text-amber-800 font-medium">
              Límite de la API de elevación alcanzado. Reintentando automáticamente...
            </div>
          </div>
        )}

        {view === 'MAP' ? (
          <>
            {/* LOS Status Overlay */}
            {selectedRepeater && userLocation && (
              <div className="absolute top-4 right-4 z-[1001] bg-white/90 backdrop-blur-md p-4 rounded-2xl shadow-xl border border-stone-200 max-w-xs animate-in fade-in slide-in-from-top-4">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-xs font-bold uppercase tracking-widest text-stone-400">Cobertura LOS</h4>
                  <button onClick={() => { setUserLocation(null); setLosStatus('IDLE'); }} className="text-stone-400 hover:text-stone-600">
                    <X size={14} />
                  </button>
                </div>
                
                <div className="flex items-center gap-3">
                  {losStatus === 'LOADING' ? (
                    <Loader2 size={24} className="text-blue-500 animate-spin" />
                  ) : losStatus === 'CLEAR' ? (
                    <CheckCircle2 size={24} className="text-emerald-500" />
                  ) : (
                    <AlertCircle size={24} className="text-rose-500" />
                  )}
                  
                  <div>
                    <p className="text-sm font-bold text-stone-800">
                      {losStatus === 'LOADING' ? 'Calculando...' : 
                       losStatus === 'CLEAR' ? 'Línea de vista despejada' : 
                       'Señal bloqueada por terreno'}
                    </p>
                    <p className="text-xs text-stone-500">
                      Desde {selectedRepeater.callsign} hasta tu ubicación
                    </p>
                  </div>
                </div>

                {losStatus !== 'LOADING' && (
                  <div className="mt-4 pt-4 border-t border-stone-100 flex justify-between items-center text-[10px] font-bold uppercase tracking-tighter">
                    <div className="flex flex-col">
                      <span className="text-stone-400">Repeater Alt</span>
                      <span className="text-stone-700">{selectedRepeater.altitude}m</span>
                    </div>
                    <div className="flex flex-col text-right">
                      <span className="text-stone-400">User Alt</span>
                      <span className="text-stone-700">{userElevation?.toFixed(0)}m</span>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Map Container */}
            <div className="h-full w-full z-0 relative">
              <MapContainer 
                center={[43.2630, -2.9350]} 
                zoom={10} 
                className="h-full w-full"
                zoomControl={false}
              >
                <LayersControl position="topright">
                  <LayersControl.BaseLayer checked name="Estándar (OSM)">
                    <TileLayer
                      attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                      url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                    />
                  </LayersControl.BaseLayer>
                  <LayersControl.BaseLayer name="Terreno (OpenTopoMap)">
                    <TileLayer
                      attribution='Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, <a href="http://viewfinderpanoramas.org">SRTM</a> | Map style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (<a href="https://creativecommons.org/licenses/by-sa/3.0/">CC-BY-SA</a>)'
                      url="https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png"
                    />
                  </LayersControl.BaseLayer>
                  <LayersControl.BaseLayer name="Satélite (Esri)">
                    <TileLayer
                      attribution='Tiles &copy; Esri &mdash; Source: Esri, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP, and the GIS User Community'
                      url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
                    />
                  </LayersControl.BaseLayer>
                </LayersControl>
                
                <MapEvents />
                <MapController repeater={selectedRepeater} userPos={userLocation} />

                {filteredAndSortedRepeaters.map((r) => (
                  <Marker 
                    key={r.id} 
                    position={[r.lat, r.lng]} 
                    icon={r.band === 'VHF' ? vhfIcon : uhfIcon}
                    eventHandlers={{
                      click: () => handleRepeaterSelect(r)
                    }}
                  >
                    <Popup className="custom-popup">
                      <div className="p-1 min-w-[180px]">
                        <div className="flex items-center justify-between mb-2">
                          <h3 className="font-black text-lg text-blue-600 m-0">{r.callsign}</h3>
                          <span className={cn(
                            "text-[10px] font-bold px-2 py-0.5 rounded-full",
                            r.band === 'VHF' ? "bg-blue-100 text-blue-700" : "bg-red-100 text-red-700"
                          )}>
                            {r.band}
                          </span>
                        </div>
                        <p className="text-sm font-bold text-stone-800 mb-3">{r.location_name}</p>
                        
                        <div className="space-y-2 text-xs">
                          <div className="flex justify-between border-b border-stone-100 pb-1">
                            <span className="text-stone-400">RX / TX</span>
                            <span className="font-mono font-bold">{r.frequency_rx} / {r.frequency_tx}</span>
                          </div>
                          <div className="flex justify-between border-b border-stone-100 pb-1">
                            <span className="text-stone-400">Offset</span>
                            <span className="font-mono font-bold">{r.offset} MHz</span>
                          </div>
                          <div className="flex justify-between border-b border-stone-100 pb-1">
                            <span className="text-stone-400">Subtonos (RX/TX)</span>
                            <span className="font-mono font-bold">{r.tone_rx} / {r.tone_tx} Hz</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-stone-400">Altitud</span>
                            <span className="font-mono font-bold">{r.altitude}m</span>
                          </div>
                        </div>
                      </div>
                    </Popup>
                  </Marker>
                ))}

                {userLocation && (
                  <Marker position={userLocation} icon={userIcon}>
                    <Popup>Tu ubicación simulada</Popup>
                  </Marker>
                )}

                {/* Repeater Coverage Polygons (Subtle) */}
                {coverage10W.length > 0 && selectedRepeater && (
                  <Polygon 
                    key={`10w-rep-${selectedRepeater.id}-${coverage10W[0][0]}`}
                    positions={coverage10W}
                    pathOptions={{
                      color: "#10b981",
                      weight: 1,
                      fillColor: "#10b981",
                      fillOpacity: 0.25,
                      fill: true
                    }}
                  />
                )}

                {coverage4W.length > 0 && selectedRepeater && (
                  <Polygon 
                    key={`4w-rep-${selectedRepeater.id}-${coverage4W[0][0]}`}
                    positions={coverage4W}
                    pathOptions={{
                      color: "#3b82f6",
                      weight: 1,
                      fillColor: "#3b82f6",
                      fillOpacity: 0.4,
                      fill: true
                    }}
                  />
                )}

                {/* User Coverage Polygons */}
                {userCoverage10W.length > 0 && userLocation && (
                  <Polygon 
                    key={`10w-user-${userLocation[0]}-${userCoverage10W[0][0]}`}
                    positions={userCoverage10W}
                    pathOptions={{
                      color: "#f59e0b", // Amber
                      weight: 2,
                      fillColor: "#f59e0b",
                      fillOpacity: 0.25,
                      fill: true
                    }}
                  />
                )}

                {userCoverage4W.length > 0 && userLocation && (
                  <Polygon 
                    key={`4w-user-${userLocation[0]}-${userCoverage4W[0][0]}`}
                    positions={userCoverage4W}
                    pathOptions={{
                      color: "#8b5cf6", // Violet
                      weight: 2,
                      fillColor: "#8b5cf6",
                      fillOpacity: 0.4,
                      fill: true
                    }}
                  />
                )}

                {/* Loading Indicator for Coverage */}
                {isCalculatingCoverage && (
                  <div className="absolute inset-0 z-[1002] flex items-center justify-center bg-white/20 backdrop-blur-[2px] pointer-events-none">
                    <div className="bg-white/90 p-4 rounded-2xl shadow-2xl border border-stone-200 flex items-center gap-3 animate-in fade-in zoom-in">
                      <Loader2 size={24} className="text-blue-600 animate-spin" />
                      <span className="text-sm font-black text-stone-800 uppercase tracking-widest">Calculando Cobertura...</span>
                    </div>
                  </div>
                )}

                {selectedRepeater && userLocation && (
                  <Polyline 
                    positions={[
                      [selectedRepeater.lat, selectedRepeater.lng],
                      userLocation
                    ]}
                    color={losStatus === 'CLEAR' ? '#10b981' : losStatus === 'BLOCKED' ? '#f43f5e' : '#3b82f6'}
                    dashArray={losStatus === 'LOADING' ? "10, 10" : "0"}
                    weight={3}
                    opacity={0.8}
                  >
                    <Tooltip permanent direction="center" className="bg-white/90 backdrop-blur-sm border-0 shadow-md text-[10px] font-bold text-stone-700 px-2 py-1 rounded-lg">
                      {calculateDistance(selectedRepeater.lat, selectedRepeater.lng, userLocation[0], userLocation[1]).toFixed(1)} km
                      {userElevation !== null && (
                        <span className="ml-1 text-stone-500">
                          (Δ {Math.abs((selectedRepeater.altitude || 0) - userElevation).toFixed(0)}m)
                        </span>
                      )}
                    </Tooltip>
                  </Polyline>
                )}
              </MapContainer>
            </div>

            {/* Legend */}
            <div className="absolute bottom-6 right-6 z-[1001] bg-white/90 backdrop-blur-md p-4 rounded-xl shadow-lg border border-stone-200 hidden sm:block">
              <h4 className="text-[10px] font-bold uppercase tracking-widest text-stone-400 mb-3">Leyenda</h4>
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <div className="w-3 h-3 rounded-full bg-blue-600 border border-white shadow-sm"></div>
                  <span>Repetidor VHF</span>
                </div>
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <div className="w-3 h-3 rounded-full bg-red-600 border border-white shadow-sm"></div>
                  <span>Repetidor UHF</span>
                </div>
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <div className="w-3 h-3 rounded-full bg-emerald-500 border border-white shadow-sm"></div>
                  <span>Tu ubicación</span>
                </div>
                <div className="pt-2 mt-2 border-t border-stone-100">
                  <div className="flex items-center gap-2 text-[10px] font-bold text-stone-400 uppercase mb-1">Cobertura Repetidor</div>
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    <div className="w-3 h-3 rounded-sm bg-blue-500/40 border border-blue-500"></div>
                    <span>Walkie (4W)</span>
                  </div>
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    <div className="w-3 h-3 rounded-sm bg-emerald-500/30 border border-emerald-500"></div>
                    <span>Móvil (10W)</span>
                  </div>
                </div>
                <div className="pt-2 mt-2 border-t border-stone-100">
                  <div className="flex items-center gap-2 text-[10px] font-bold text-stone-400 uppercase mb-1">Tu Cobertura</div>
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    <div className="w-3 h-3 rounded-sm bg-violet-500/50 border border-violet-500"></div>
                    <span>Walkie (4W)</span>
                  </div>
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    <div className="w-3 h-3 rounded-sm bg-amber-500/40 border border-amber-500"></div>
                    <span>Móvil (10W)</span>
                  </div>
                </div>
              </div>
            </div>
          </>
        ) : (
          /* List View */
          <div className="h-full w-full bg-white p-6 md:p-10 overflow-y-auto pt-16">
            <div className="max-w-6xl mx-auto">
              <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-10">
                <div>
                  <h2 className="text-3xl font-black text-stone-900 mb-2">Listado de Repetidores</h2>
                  <p className="text-stone-500 font-medium">Todos los repetidores de Bizkaia en una vista detallada.</p>
                </div>
                <div className="flex items-center gap-2 text-xs font-bold text-stone-400 uppercase tracking-widest">
                  <Info size={14} />
                  <span>{filteredAndSortedRepeaters.length} repetidores encontrados</span>
                </div>
              </div>

              <div className="bg-white border border-stone-200 rounded-2xl overflow-hidden shadow-sm">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-stone-50 border-b border-stone-200">
                        <th className="p-4">
                          <button onClick={() => toggleSort('callsign')} className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-stone-400 hover:text-blue-600 transition-colors">
                            Indicativo <ArrowUpDown size={12} />
                          </button>
                        </th>
                        <th className="p-4">
                          <span className="text-[10px] font-black uppercase tracking-widest text-stone-400">Ubicación</span>
                        </th>
                        <th className="p-4">
                          <button onClick={() => toggleSort('frequency_rx')} className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-stone-400 hover:text-blue-600 transition-colors">
                            Frecuencias <ArrowUpDown size={12} />
                          </button>
                        </th>
                        <th className="p-4">
                          <button onClick={() => toggleSort('band')} className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-stone-400 hover:text-blue-600 transition-colors">
                            Banda <ArrowUpDown size={12} />
                          </button>
                        </th>
                        <th className="p-4">
                          <button onClick={() => toggleSort('altitude')} className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-stone-400 hover:text-blue-600 transition-colors">
                            Altitud <ArrowUpDown size={12} />
                          </button>
                        </th>
                        <th className="p-4"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {filteredAndSortedRepeaters.map((r) => (
                        <tr key={r.id} className="hover:bg-stone-50 transition-colors group">
                          <td className="p-4">
                            <span className="font-black text-blue-600">{r.callsign}</span>
                          </td>
                          <td className="p-4">
                            <span className="text-sm font-bold text-stone-800">{r.location_name}</span>
                          </td>
                          <td className="p-4">
                            <div className="flex flex-col">
                              <span className="text-sm font-mono font-bold text-stone-700">RX: {r.frequency_rx} MHz</span>
                              <span className="text-[10px] text-stone-400 font-bold">TX: {r.frequency_tx} | T: {r.tone_rx}/{r.tone_tx}</span>
                            </div>
                          </td>
                          <td className="p-4">
                            <span className={cn(
                              "text-[10px] font-black px-2 py-0.5 rounded-full",
                              r.band === 'VHF' ? "bg-blue-100 text-blue-700" : "bg-red-100 text-red-700"
                            )}>
                              {r.band}
                            </span>
                          </td>
                          <td className="p-4">
                            <span className="text-sm font-bold text-stone-600">{r.altitude}m</span>
                          </td>
                          <td className="p-4 text-right">
                            <button 
                              onClick={() => handleRepeaterSelect(r)}
                              className="p-2 text-stone-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-all"
                            >
                              <ExternalLink size={18} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Admin Modal */}
      {isAdminModalOpen && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center p-4 bg-stone-900/40 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white w-full max-w-4xl rounded-3xl shadow-2xl overflow-hidden animate-in slide-in-from-bottom-4 flex flex-col max-h-[80vh]">
            <div className="p-6 border-b border-stone-100 flex justify-between items-center bg-stone-50">
              <div>
                <h3 className="text-xl font-black text-stone-900">Sugerencias Recibidas</h3>
                <p className="text-xs text-stone-500 font-medium">Revisa y aprueba las sugerencias de los usuarios.</p>
              </div>
              <button onClick={() => setIsAdminModalOpen(false)} className="p-2 text-stone-400 hover:text-stone-600 hover:bg-stone-100 rounded-full transition-all">
                <X size={20} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6">
              {suggestions.length > 0 ? (
                <div className="space-y-4">
                  {suggestions.map((s) => (
                    <div key={s.id} className="p-4 border border-stone-200 rounded-2xl bg-stone-50 flex flex-col md:flex-row justify-between gap-4">
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 flex-1">
                        <div>
                          <span className="text-[10px] font-black uppercase text-stone-400 block">Indicativo</span>
                          <span className="font-bold text-blue-600">{s.callsign}</span>
                        </div>
                        <div>
                          <span className="text-[10px] font-black uppercase text-stone-400 block">Ubicación</span>
                          <span className="font-bold text-stone-800">{s.location_name}</span>
                        </div>
                        <div>
                          <span className="text-[10px] font-black uppercase text-stone-400 block">RX / TX</span>
                          <span className="font-mono font-bold">{s.frequency_rx} / {s.frequency_tx} MHz</span>
                        </div>
                        <div>
                          <span className="text-[10px] font-black uppercase text-stone-400 block">Subtonos</span>
                          <span className="font-mono font-bold">{s.tone_rx} / {s.tone_tx} Hz</span>
                        </div>
                        <div>
                          <span className="text-[10px] font-black uppercase text-stone-400 block">Banda</span>
                          <span className={cn(
                            "text-[10px] font-black px-2 py-0.5 rounded-full",
                            s.band === 'VHF' ? "bg-blue-100 text-blue-700" : "bg-red-100 text-red-700"
                          )}>
                            {s.band}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button className="flex-1 md:flex-none px-4 py-2 bg-emerald-500 text-white rounded-xl text-xs font-bold hover:bg-emerald-600 transition-all">Aprobar</button>
                        <button className="flex-1 md:flex-none px-4 py-2 bg-stone-200 text-stone-600 rounded-xl text-xs font-bold hover:bg-stone-300 transition-all">Rechazar</button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-center py-20">
                  <CheckCircle2 size={48} className="mx-auto text-stone-200 mb-4" />
                  <p className="text-stone-500 font-medium">No hay sugerencias pendientes</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Suggestion Modal */}
      {isSuggestionModalOpen && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center p-4 bg-stone-900/40 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white w-full max-w-xl rounded-3xl shadow-2xl overflow-hidden animate-in slide-in-from-bottom-4">
            <div className="p-6 border-b border-stone-100 flex justify-between items-center bg-stone-50">
              <div>
                <h3 className="text-xl font-black text-stone-900">Sugerir Repetidor</h3>
                <p className="text-xs text-stone-500 font-medium">Envía información para añadir o editar un repetidor.</p>
              </div>
              <button onClick={() => setIsSuggestionModalOpen(false)} className="p-2 text-stone-400 hover:text-stone-600 hover:bg-stone-100 rounded-full transition-all">
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSuggestionSubmit} className="p-6 space-y-6">
              {suggestionStatus === 'SUCCESS' ? (
                <div className="py-10 text-center space-y-4">
                  <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto">
                    <CheckCircle2 size={32} />
                  </div>
                  <h4 className="text-xl font-bold text-stone-900">¡Sugerencia enviada!</h4>
                  <p className="text-sm text-stone-500">Gracias por colaborar. Revisaremos la información pronto.</p>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-widest text-stone-400 ml-1">Indicativo</label>
                      <input 
                        required
                        type="text" 
                        placeholder="Ej: ED2YAE"
                        value={suggestionForm.callsign}
                        onChange={(e) => setSuggestionForm({...suggestionForm, callsign: e.target.value})}
                        className="w-full px-4 py-2.5 bg-stone-50 border border-stone-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-widest text-stone-400 ml-1">Ubicación</label>
                      <input 
                        required
                        type="text" 
                        placeholder="Ej: Monte Oiz"
                        value={suggestionForm.location_name}
                        onChange={(e) => setSuggestionForm({...suggestionForm, location_name: e.target.value})}
                        className="w-full px-4 py-2.5 bg-stone-50 border border-stone-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-widest text-stone-400 ml-1">Frecuencia RX</label>
                      <input 
                        required
                        type="text" 
                        placeholder="145.600"
                        value={suggestionForm.frequency_rx}
                        onChange={(e) => setSuggestionForm({...suggestionForm, frequency_rx: e.target.value})}
                        className="w-full px-4 py-2.5 bg-stone-50 border border-stone-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-widest text-stone-400 ml-1">Frecuencia TX</label>
                      <input 
                        required
                        type="text" 
                        placeholder="145.000"
                        value={suggestionForm.frequency_tx}
                        onChange={(e) => setSuggestionForm({...suggestionForm, frequency_tx: e.target.value})}
                        className="w-full px-4 py-2.5 bg-stone-50 border border-stone-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-widest text-stone-400 ml-1">Offset</label>
                      <input 
                        type="text" 
                        placeholder="-0.600"
                        value={suggestionForm.offset}
                        onChange={(e) => setSuggestionForm({...suggestionForm, offset: e.target.value})}
                        className="w-full px-4 py-2.5 bg-stone-50 border border-stone-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-widest text-stone-400 ml-1">Subtono RX</label>
                      <input 
                        type="text" 
                        placeholder="88.5"
                        value={suggestionForm.tone_rx}
                        onChange={(e) => setSuggestionForm({...suggestionForm, tone_rx: e.target.value})}
                        className="w-full px-4 py-2.5 bg-stone-50 border border-stone-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-widest text-stone-400 ml-1">Subtono TX</label>
                      <input 
                        type="text" 
                        placeholder="88.5"
                        value={suggestionForm.tone_tx}
                        onChange={(e) => setSuggestionForm({...suggestionForm, tone_tx: e.target.value})}
                        className="w-full px-4 py-2.5 bg-stone-50 border border-stone-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-widest text-stone-400 ml-1">Banda</label>
                      <select 
                        value={suggestionForm.band}
                        onChange={(e) => setSuggestionForm({...suggestionForm, band: e.target.value as 'VHF' | 'UHF'})}
                        className="w-full px-4 py-2.5 bg-stone-50 border border-stone-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all appearance-none"
                      >
                        <option value="VHF">VHF</option>
                        <option value="UHF">UHF</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-widest text-stone-400 ml-1">Latitud</label>
                      <input 
                        type="text" 
                        placeholder="43.2267"
                        value={suggestionForm.lat}
                        onChange={(e) => setSuggestionForm({...suggestionForm, lat: e.target.value})}
                        className="w-full px-4 py-2.5 bg-stone-50 border border-stone-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-widest text-stone-400 ml-1">Longitud</label>
                      <input 
                        type="text" 
                        placeholder="-2.5947"
                        value={suggestionForm.lng}
                        onChange={(e) => setSuggestionForm({...suggestionForm, lng: e.target.value})}
                        className="w-full px-4 py-2.5 bg-stone-50 border border-stone-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-widest text-stone-400 ml-1">Altitud (m)</label>
                      <input 
                        type="text" 
                        placeholder="1026"
                        value={suggestionForm.altitude}
                        onChange={(e) => setSuggestionForm({...suggestionForm, altitude: e.target.value})}
                        className="w-full px-4 py-2.5 bg-stone-50 border border-stone-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                      />
                    </div>
                  </div>

                  <button 
                    type="submit"
                    disabled={suggestionStatus === 'SENDING'}
                    className="w-full flex items-center justify-center gap-2 py-4 bg-blue-600 text-white rounded-2xl font-bold text-sm hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-lg shadow-blue-200"
                  >
                    {suggestionStatus === 'SENDING' ? (
                      <Loader2 size={20} className="animate-spin" />
                    ) : (
                      <>
                        <Send size={18} /> Enviar Sugerencia
                      </>
                    )}
                  </button>
                </>
              )}
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
