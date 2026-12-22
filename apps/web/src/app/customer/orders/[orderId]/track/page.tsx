import { OrderStatusTracker } from '../../../../../components/customer/OrderStatusTracker';

interface CustomerOrderTrackPageProps {
  params: {
    orderId: string;
  };
}

export default function CustomerOrderTrackPage({ params }: CustomerOrderTrackPageProps) {
  return <OrderStatusTracker orderId={decodeURIComponent(params.orderId)} />;
}
