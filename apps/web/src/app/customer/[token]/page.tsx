import { QrBootstrapView } from '../../../components/customer/QrBootstrapView';

interface CustomerQrPageProps {
  params: {
    token: string;
  };
}

export default function CustomerQrBootstrapPage({ params }: CustomerQrPageProps) {
  return <QrBootstrapView token={decodeURIComponent(params.token)} />;
}
